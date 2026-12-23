// Multipart sessions: the permission probe before the
// upload is made and again at completion follows supabase/storage's `createMultiPartUpload`
// (`prepareUpload`, which runs `canUpload`) and `completeMultiPartUpload` (`canUpload`) in
// src/storage/protocols/s3/s3-handler.ts, commit be3cecb4, Apache License 2.0; changed: see NOTICE.
import {
  type ByteStore,
  MAX_PRESIGN_EXPIRY_SECONDS,
  type PresignedRequest,
  type UploadedPart,
} from "../bytes/byte-store";
import { MultipartUploadMissingError } from "../bytes/byte-store-errors";
import { STORAGE_OPERATION, type StorageOperation } from "../constants";
import { AppError } from "../errors";
import { type Deferred, deferRefusal, deferredValue } from "./deferred-refusal";
import type { AdmittedWrite, ObjectUploads } from "./object-uploads";
import { OBJECT_WRITE_MODE } from "./object-writes";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type { StorageTablesOf } from "./storage-tables";
import { sweepStaleSessions } from "./upload-session-sweep";
import {
  partSizeOf,
  refuseUnlessCallers,
  refuseUnlessOpen,
  sessionPartSizeOf,
  targetOf,
  type UploadSession,
  type UploadSessionWrite,
} from "./upload-sessions";

const MS_PER_SECOND = 1000;
const SECONDS_PER_HOUR = 3600;

export interface MultipartDeps {
  readonly tables: StorageTablesOf;
  readonly byteStore: ByteStore;
  readonly uploads: Pick<ObjectUploads, "admittedWrite">;
  readonly now: () => Date;
}

/** A session as asked: the file it will write, its whole size, and whether it may replace one. */
export interface SessionRequest {
  readonly bucketName: string;
  readonly objectName: string;
  readonly contentType: string | null;
  readonly cacheControl: string | null;
  readonly metadata: unknown;
  readonly sizeBytes: number;
  readonly upsert: boolean;
}

/** A session's create, probed: what it will write and whether it may replace. */
export interface AdmittedSession {
  readonly probed: AdmittedWrite;
  readonly upsert: boolean;
}

/** A session as a client resumes it: the session and how many parts the byte store holds. */
export interface SessionDetails {
  readonly session: UploadSession;
  readonly partsLanded: number;
}

export interface SignedPart {
  readonly partNumber: number;
  readonly request: PresignedRequest;
  readonly expiresAt: Date;
}

/** The session the caller opened, read as the server's login; `lock` holds its row to the transaction's end. */
export async function sessionOfCall(
  deps: Pick<MultipartDeps, "tables">,
  tx: ScopedTransaction,
  call: StorageCall,
  lookup: { readonly id: string; readonly lock: boolean },
): Promise<UploadSession> {
  const found = await tx.asService((raw) =>
    deps.tables(raw).uploadSessions.find(lookup.id, lookup.lock),
  );
  return refuseUnlessCallers(found, call);
}

/** The caller's session, refused once past its life. */
async function openSessionOf(
  deps: MultipartDeps,
  call: StorageCall,
  id: string,
  operation: StorageOperation,
): Promise<UploadSession> {
  const session = await scoped(call, operation, (tx) =>
    sessionOfCall(deps, tx, call, { id, lock: false }),
  );
  return refuseUnlessOpen(session, deps.now());
}

/** A part URL lives the default signed URL life, never past its session nor the byte store's longest presign. */
function partExpiryOf(
  deps: MultipartDeps,
  call: StorageCall,
  session: UploadSession,
): Date {
  const now = deps.now().getTime();
  const defaultSeconds = call.settings.signedUrlDefaultTtlSeconds;
  const sessionSecondsLeft = Math.floor(
    (session.expiresAt.getTime() - now) / MS_PER_SECOND,
  );
  const seconds = Math.min(
    defaultSeconds,
    sessionSecondsLeft,
    MAX_PRESIGN_EXPIRY_SECONDS,
  );
  return new Date(now + Math.max(seconds, 1) * MS_PER_SECOND);
}

/** A byte store that no longer holds the upload: the session has ended. */
async function onOpenUpload<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MultipartUploadMissingError) {
      throw new AppError("storage_upload_session_not_found");
    }
    throw error;
  }
}

function sessionWriteOf(
  deps: MultipartDeps,
  call: StorageCall,
  admitted: AdmittedSession,
  multipartId: string,
): UploadSessionWrite {
  const { write, bucket } = admitted.probed;
  const { settings } = call;
  const ttlMs =
    settings.uploadSessionTtlHours * SECONDS_PER_HOUR * MS_PER_SECOND;
  return {
    bucketId: bucket.id,
    name: write.name,
    byteKey: write.byteKey,
    multipartId,
    partSizeBytes: sessionPartSizeOf(settings, write.size),
    sizeBytes: write.size,
    ownerId: write.ownerId,
    keyId: call.principal.caller.keyId,
    principalKind: call.principal.kind,
    mimeType: write.mimeType,
    cacheControl: write.cacheControl,
    userMetadata: write.userMetadata,
    upsert: admitted.upsert,
    expiresAt: new Date(deps.now().getTime() + ttlMs),
  };
}

async function probedSession(
  deps: MultipartDeps,
  call: StorageCall,
  request: SessionRequest,
): Promise<AdmittedSession> {
  const mode = request.upsert
    ? OBJECT_WRITE_MODE.overwrite
    : OBJECT_WRITE_MODE.create;
  const probe = { ...request, rule: { mode } };
  const operation = STORAGE_OPERATION.multipartCreate;
  const write = await deps.uploads.admittedWrite(call, probe, operation);
  return { probed: write, upsert: request.upsert };
}

/** A URL per part asked, each bound to its part's exact size. */
async function signParts(
  deps: MultipartDeps,
  call: StorageCall,
  id: string,
  partNumbers: readonly number[],
): Promise<readonly SignedPart[]> {
  const operation = STORAGE_OPERATION.multipartSignParts;
  const session = await openSessionOf(deps, call, id, operation);
  const expiresAt = partExpiryOf(deps, call, session);
  const expiresInSeconds = Math.round(
    (expiresAt.getTime() - deps.now().getTime()) / MS_PER_SECOND,
  );
  const signed: SignedPart[] = [];
  for (const partNumber of partNumbers) {
    const sizeBytes = partSizeOf(session, partNumber);
    const part = { ...targetOf(session), partNumber };
    const request = await onOpenUpload(() =>
      deps.byteStore.presignPart(part, { expiresInSeconds, sizeBytes }),
    );
    signed.push({ partNumber, request, expiresAt });
  }
  return signed;
}

async function listParts(
  deps: MultipartDeps,
  call: StorageCall,
  id: string,
): Promise<readonly UploadedPart[]> {
  const operation = STORAGE_OPERATION.multipartListParts;
  const session = await openSessionOf(deps, call, id, operation);
  const landed = await onOpenUpload(() =>
    deps.byteStore.listParts(targetOf(session)),
  );
  return [...landed].sort((a, b) => a.partNumber - b.partNumber);
}

async function detailsOf(
  deps: MultipartDeps,
  call: StorageCall,
  id: string,
): Promise<SessionDetails> {
  const operation = STORAGE_OPERATION.multipartGet;
  const session = await openSessionOf(deps, call, id, operation);
  const landed = await onOpenUpload(() =>
    deps.byteStore.listParts(targetOf(session)),
  );
  return { session, partsLanded: landed.length };
}

async function abortSession(
  deps: MultipartDeps,
  tx: ScopedTransaction,
  target: { readonly call: StorageCall; readonly id: string },
): Promise<void> {
  const { call, id } = target;
  const session = await sessionOfCall(deps, tx, call, { id, lock: true });
  await deps.byteStore.abortMultipart(targetOf(session));
  await tx.asService((raw) =>
    deps.tables(raw).uploadSessions.delete(session.id),
  );
}

/** Multipart upload sessions: the caller's own upload is probed before the session is made, so an access rule or a limit refuses before any byte moves; the parts then go straight to the byte store on presigned URLs, and completion judges the rules and the limits again as it writes the row. */
export function createMultipartSessions(deps: MultipartDeps) {
  return {
    /** The probe, run before the keyed transaction: a refusal is answered there, after a replay is looked for. */
    admit(
      call: StorageCall,
      request: SessionRequest,
    ): Promise<Deferred<AdmittedSession>> {
      return deferRefusal(() => probedSession(deps, call, request));
    },

    /** The byte store's upload and the session row, in the keyed transaction, stale sessions cleared first. */
    async open(
      tx: ScopedTransaction,
      call: StorageCall,
      deferred: Deferred<AdmittedSession>,
    ): Promise<UploadSession> {
      const admitted = deferredValue(deferred);
      await tx.asService((raw) => sweepStaleSessions(deps, raw));
      const { write, bucket } = admitted.probed;
      const upload = await deps.byteStore.createMultipart(write.byteKey, {
        contentType: write.mimeType,
      });
      const fields = sessionWriteOf(deps, call, admitted, upload.uploadId);
      const id = await tx.asService((raw) =>
        deps.tables(raw).uploadSessions.insert(fields),
      );
      return { ...fields, id, bucketName: bucket.name };
    },

    /** The caller's open session and the parts landed so far: what a client resumes from without listing them. */
    details: (call: StorageCall, id: string) => detailsOf(deps, call, id),

    signParts: (call: StorageCall, id: string, numbers: readonly number[]) =>
      signParts(deps, call, id, numbers),

    /** The parts landed so far, by part number: what a client resumes from. */
    listParts: (call: StorageCall, id: string) => listParts(deps, call, id),

    /** The upload given up at the byte store and the row dropped; a session past its life may still be aborted. */
    abort: (tx: ScopedTransaction, call: StorageCall, id: string) =>
      abortSession(deps, tx, { call, id }),
  };
}

export type MultipartSessions = ReturnType<typeof createMultipartSessions>;
