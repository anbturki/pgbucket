// Resumable (TUS) uploads: the permission probe as the caller at creation and the row
// written as the caller at completion follow supabase/storage's TUS lifecycle
// (`onIncomingRequest`, `onCreate`, `onUploadFinish` in src/http/routes/tus/lifecycle.ts,
// commit be3cecb4), Apache License 2.0; changed: see NOTICE.
import type { ByteObject, ByteStore } from "../bytes/byte-store";
import {
  STORAGE_OPERATION,
  STORAGE_UPLOAD_SESSION_SWEEP,
  type StorageOperation,
} from "../constants";
import { AppError } from "../errors";
import type { MediaTypeCatalogue } from "./media-types";
import {
  maxUploadBytesOf,
  mediaTypeOfUpload,
  refuseSize,
} from "./object-rules";
import type { ObjectUploads } from "./object-uploads";
import {
  OBJECT_WRITE_MODE,
  type ObjectWriteRule,
  writeObjectRow,
} from "./object-writes";
import { ownerOf } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import {
  type ResumableUpload,
  type ResumableUploadWrite,
  refuseUnlessCreators,
} from "./resumable-rows";
import { bucketAsServer } from "./server-buckets";
import { type StorageCall, scoped } from "./storage-call";
import type {
  Bucket,
  ObjectWrite,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";
import { MS_PER_HOUR } from "./time";

export interface ResumableDeps {
  readonly tables: StorageTablesOf;
  readonly catalogue: MediaTypeCatalogue;
  readonly byteStore: Pick<ByteStore, "head">;
  readonly uploads: Pick<ObjectUploads, "admittedWrite">;
  readonly now: () => Date;
}

/** An upload as its creation asks: the file it will write under the byte key the TUS id names. */
export interface ResumableRequest {
  readonly byteKey: string;
  readonly bucketName: string;
  readonly objectName: string;
  readonly contentType: string | null;
  readonly cacheControl: string | null;
  readonly metadata: unknown;
  readonly sizeBytes: number;
  readonly upsert: boolean;
}

function ruleOf(upsert: boolean): ObjectWriteRule {
  const mode = upsert ? OBJECT_WRITE_MODE.overwrite : OBJECT_WRITE_MODE.create;
  return { mode };
}

function rowOf(
  deps: ResumableDeps,
  call: StorageCall,
  request: ResumableRequest,
  admitted: Pick<
    ObjectWrite,
    "bucketId" | "mimeType" | "cacheControl" | "userMetadata"
  >,
): ResumableUploadWrite {
  const { principal, settings } = call;
  const ttlMs = settings.uploadSessionTtlHours * MS_PER_HOUR;
  return {
    byteKey: request.byteKey,
    bucketId: admitted.bucketId,
    name: request.objectName,
    sizeBytes: request.sizeBytes,
    mimeType: admitted.mimeType,
    cacheControl: admitted.cacheControl,
    userMetadata: admitted.userMetadata,
    upsert: request.upsert,
    keyId: principal.caller.keyId,
    principalKind: principal.kind,
    ownerId: ownerOf(principal),
    expiresAt: new Date(deps.now().getTime() + ttlMs),
  };
}

/** The probe as the caller, then the row: a rule or a limit refuses before the byte store opens anything. */
async function begin(
  deps: ResumableDeps,
  call: StorageCall,
  request: ResumableRequest,
): Promise<ResumableUploadWrite> {
  const probe = { ...request, rule: ruleOf(request.upsert) };
  const operation = STORAGE_OPERATION.tusUploadCreate;
  const { bucket, write } = await deps.uploads.admittedWrite(
    call,
    probe,
    operation,
  );
  const row = rowOf(deps, call, request, { ...write, bucketId: bucket.id });
  await scoped(call, operation, (tx) => insertRow(deps, tx, row));
  return row;
}

/** The row, stale rows cleared first. */
function insertRow(
  deps: ResumableDeps,
  tx: ScopedTransaction,
  row: ResumableUploadWrite,
): Promise<void> {
  const limit = STORAGE_UPLOAD_SESSION_SWEEP.sessionsPerPass;
  return tx.asService(async (raw) => {
    const rows = deps.tables(raw).resumableUploads;
    await rows.deleteStale(deps.now(), limit);
    await rows.insert(row);
  });
}

async function creatorsUpload(
  deps: ResumableDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  lookup: { readonly byteKey: string; readonly lock: boolean },
): Promise<ResumableUpload> {
  const found = await tx.asService((raw) =>
    deps.tables(raw).resumableUploads.find(lookup.byteKey, lookup.lock),
  );
  return refuseUnlessCreators(found, call);
}

/** The caller's own upload; past its life it takes no more bytes, though it may still be ended. */
async function reach(
  deps: ResumableDeps,
  call: StorageCall,
  target: { readonly byteKey: string; readonly operation: StorageOperation },
): Promise<ResumableUpload> {
  const upload = await scoped(call, target.operation, (tx) =>
    creatorsUpload(deps, tx, call, { byteKey: target.byteKey, lock: false }),
  );
  const mayEnd = target.operation === STORAGE_OPERATION.tusUploadDelete;
  if (!mayEnd && upload.expiresAt <= deps.now()) {
    throw new AppError("storage_upload_session_expired");
  }
  return upload;
}

/** The row completion writes: the bytes as stored, judged again against the bucket and the settings as they are now. */
function writeOf(
  deps: ResumableDeps,
  call: StorageCall,
  completion: {
    readonly upload: ResumableUpload;
    readonly stored: ByteObject;
    readonly bucket: Bucket;
  },
): ObjectWrite {
  const { upload, stored, bucket } = completion;
  const { settings } = call;
  const rules = { settings, bucket, catalogue: deps.catalogue };
  return {
    bucketId: bucket.id,
    name: upload.name,
    ownerId: upload.ownerId,
    byteKey: upload.byteKey,
    size: refuseSize(stored.sizeBytes, maxUploadBytesOf(settings, bucket)),
    mimeType: mediaTypeOfUpload(upload.mimeType, upload.name, rules),
    sha256: null,
    etag: stored.etag,
    cacheControl: upload.cacheControl,
    userMetadata: upload.userMetadata,
  };
}

/** The bytes the byte store joined, of exactly the size the upload declared. */
async function storedBytes(deps: ResumableDeps, upload: ResumableUpload) {
  const stored = await deps.byteStore.head(upload.byteKey);
  if (stored?.sizeBytes !== upload.sizeBytes) {
    throw new AppError("storage_upload_incomplete");
  }
  return stored;
}

/** One transaction as the caller: the row written under its rules and the limits as they are now, and the upload's row dropped. Bytes a refusal leaves stay for the byte sweep. */
async function finish(
  deps: ResumableDeps,
  call: StorageCall,
  byteKey: string,
): Promise<StoredObject> {
  const operation = STORAGE_OPERATION.tusUploadPart;
  return scoped(call, operation, async (tx) => {
    const upload = await creatorsUpload(deps, tx, call, {
      byteKey,
      lock: true,
    });
    const stored = await storedBytes(deps, upload);
    const bucket = await bucketAsServer(deps.tables, tx, upload.bucketName);
    if (bucket.id !== upload.bucketId) {
      throw new AppError("storage_upload_session_not_found");
    }
    const write = writeOf(deps, call, { upload, stored, bucket });
    const rule = ruleOf(upload.upsert);
    const object = await writeObjectRow(deps.tables, tx, write, rule);
    await tx.asService((raw) =>
      deps.tables(raw).resumableUploads.delete(byteKey),
    );
    return object;
  });
}

/** Resumable uploads: the caller's own upload is probed before the byte store opens it, so a rule or a limit refuses before any byte moves; every later request reaches it only as the caller who began it; the last byte writes the object row as that caller, judged again. */
export function createResumableLifecycle(deps: ResumableDeps) {
  return {
    begin: (call: StorageCall, request: ResumableRequest) =>
      begin(deps, call, request),
    reach: (call: StorageCall, byteKey: string, operation: StorageOperation) =>
      reach(deps, call, { byteKey, operation }),
    finish: (call: StorageCall, byteKey: string) => finish(deps, call, byteKey),
    /** The row of an upload the byte store has ended. */
    async forget(call: StorageCall, byteKey: string): Promise<void> {
      const operation = STORAGE_OPERATION.tusUploadDelete;
      await scoped(call, operation, (tx) =>
        tx.asService((raw) =>
          deps.tables(raw).resumableUploads.delete(byteKey),
        ),
      );
    },
  };
}

export type ResumableLifecycle = ReturnType<typeof createResumableLifecycle>;
