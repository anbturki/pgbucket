// The upload's order (a fresh byte key per write, the row written as the caller under row
// level security, no byte deleted after the row commits) follows supabase/storage
// (src/storage/uploader.ts, commit be3cecb4), Apache License 2.0; changed: see NOTICE.

import type { ByteStore } from "../bytes/byte-store";
import { ByteSizeMismatchError } from "../bytes/byte-store-errors";
import { STORAGE_OPERATION, type StorageOperation } from "../constants";
import { AppError } from "../errors";
import { type ContentHashing, canonicalJson } from "./content-hashing";
import type { Answer, KeyedAnswers } from "./keyed-answers";
import type { MediaTypeCatalogue } from "./media-types";
import { cacheControlOf, userMetadataOf } from "./object-metadata";
import {
  maxUploadBytesOf,
  mediaTypeOfUpload,
  refuseInvalidObjectName,
  refuseSize,
} from "./object-rules";
import {
  isReplacing,
  type ObjectWriteRule,
  writeObjectRow,
} from "./object-writes";
import { ownerOf } from "./principal";
import { bucketAsServer } from "./server-buckets";
import { type StorageCall, scoped } from "./storage-call";
import type {
  Bucket,
  ObjectWrite,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";

/** An upload as judged before any byte: everything but its body. */
export type UploadProbe = Omit<UploadRequest, "body">;

export interface UploadRequest {
  readonly bucketName: string;
  readonly objectName: string;
  /** How it meets a file of the same name: `x-upsert` or PUT, and `If-Match` or `If-None-Match`. */
  readonly rule: ObjectWriteRule;
  readonly contentType: string | null;
  /** The `Cache-Control` asked for the file, as sent; `null` for none. */
  readonly cacheControl: string | null;
  /** The custom metadata asked for the file, as decoded; `null` for none. */
  readonly metadata: unknown;
  /** `Content-Length`; `null` when the request did not say. */
  readonly sizeBytes: number | null;
  readonly body: ReadableStream<Uint8Array>;
}

export interface UploadDeps {
  readonly tables: StorageTablesOf;
  readonly catalogue: MediaTypeCatalogue;
  readonly byteStore: ByteStore;
  readonly hashing: ContentHashing;
  readonly keyed: KeyedAnswers;
  readonly newByteKey: () => string;
}

export interface AdmittedWrite {
  readonly bucket: Bucket;
  readonly write: ObjectWrite;
}

export type UploadAnswerOf = (object: StoredObject, bucket: Bucket) => Answer;

/** Ends the permission probe's transaction in a rollback once its write was admitted. */
class ProbeAdmitted extends Error {
  readonly bucket: Bucket;
  readonly write: ObjectWrite;

  constructor(bucket: Bucket, write: ObjectWrite) {
    super("probe admitted");
    this.bucket = bucket;
    this.write = write;
  }
}

function operationOf(request: UploadProbe): StorageOperation {
  if (isReplacing(request.rule)) return STORAGE_OPERATION.objectUploadUpdate;
  return STORAGE_OPERATION.objectUpload;
}

/** The row an upload will write: its key fresh, its size and type judged against the bucket and the settings. */
function writeOf(
  deps: UploadDeps,
  call: StorageCall,
  request: UploadProbe,
  bucket: Bucket,
): ObjectWrite {
  const { settings } = call;
  const rules = { settings, bucket, catalogue: deps.catalogue };
  const maxBytes = maxUploadBytesOf(settings, bucket);
  return {
    bucketId: bucket.id,
    name: request.objectName,
    ownerId: ownerOf(call.principal),
    byteKey: deps.newByteKey(),
    size: refuseSize(request.sizeBytes, maxBytes),
    mimeType: mediaTypeOfUpload(request.contentType, request.objectName, rules),
    sha256: null,
    etag: null,
    cacheControl: cacheControlOf(request.cacheControl, settings),
    userMetadata: userMetadataOf(request.metadata, settings),
  };
}

/** The permission probe (supabase/storage's `testPermission`): the write runs as the caller and rolls back once admitted. */
async function probe(
  deps: UploadDeps,
  call: StorageCall,
  request: UploadProbe,
  operation: StorageOperation = operationOf(request),
): Promise<ProbeAdmitted> {
  try {
    await scoped(call, operation, async (tx) => {
      const bucket = await bucketAsServer(deps.tables, tx, request.bucketName);
      const write = writeOf(deps, call, request, bucket);
      await writeObjectRow(deps.tables, tx, write, request.rule);
      throw new ProbeAdmitted(bucket, write);
    });
  } catch (error) {
    if (error instanceof ProbeAdmitted) return error;
    throw error;
  }
  throw new AppError("internal");
}

/** The body to its fresh key, its SHA-256 taken on the way; a body of another size than declared keeps nothing. */
async function putBytes(
  deps: UploadDeps,
  write: ObjectWrite,
  body: ReadableStream<Uint8Array>,
): Promise<ObjectWrite> {
  const digesting = deps.hashing.digesting();
  const options = { sizeBytes: write.size, contentType: write.mimeType };
  try {
    const stored = await deps.byteStore.put(
      write.byteKey,
      body.pipeThrough(digesting.stream),
      options,
    );
    return { ...write, etag: stored.etag, sha256: digesting.digest() };
  } catch (error) {
    if (error instanceof ByteSizeMismatchError)
      throw new AppError("bad_request");
    throw error;
  }
}

/** The bytes to their key, then the row and its idempotency record in one keyed transaction. */
async function storeUpload(
  deps: UploadDeps,
  call: StorageCall,
  admitted: AdmittedWrite & {
    readonly request: UploadRequest;
    readonly answerOf: UploadAnswerOf;
  },
) {
  const { request, answerOf } = admitted;
  const written = await putBytes(deps, admitted.write, request.body);
  const asked = [
    call.method,
    call.path,
    canonicalJson(request.rule),
    written.mimeType,
    written.sha256,
    written.cacheControl ?? "",
    canonicalJson(written.userMetadata),
  ];
  const fingerprint = deps.hashing.hashText(asked.join("\n"));
  return scoped(call, operationOf(request), (tx) =>
    deps.keyed.within(tx, call, fingerprint, async () =>
      answerOf(
        await writeObjectRow(deps.tables, tx, written, request.rule),
        admitted.bucket,
      ),
    ),
  );
}

/** Uploads: the row is written as the caller first, in a transaction rolled back once admitted, so an access rule or a limit refuses before any byte moves and no connection is held while bytes stream; the bytes then go to a fresh key; the row is written again as the caller, with its size, etag and SHA-256, in the one transaction that also records the idempotency key. A failure after the bytes landed leaves them for the byte sweep: bytes are never deleted here, not even its own. */
export function createObjectUploads(deps: UploadDeps) {
  return {
    /** The probe alone, nothing written (supabase/storage's `canUpload`, run before an upload URL is signed): the bucket it would write into. */
    async admitted(call: StorageCall, request: UploadProbe): Promise<Bucket> {
      refuseInvalidObjectName(request.objectName);
      return (await probe(deps, call, request)).bucket;
    },
    /** The probe under another route's operation (a multipart session's): the bucket, and the row it would write, its byte key fresh. */
    async admittedWrite(
      call: StorageCall,
      request: UploadProbe,
      operation: StorageOperation,
    ): Promise<AdmittedWrite> {
      refuseInvalidObjectName(request.objectName);
      const { bucket, write } = await probe(deps, call, request, operation);
      return { bucket, write };
    },
    async upload(
      call: StorageCall,
      request: UploadRequest,
      answerOf: UploadAnswerOf,
    ) {
      refuseInvalidObjectName(request.objectName);
      const { bucket, write } = await probe(deps, call, request);
      return storeUpload(deps, call, { bucket, write, request, answerOf });
    },
  };
}

export type ObjectUploads = ReturnType<typeof createObjectUploads>;
