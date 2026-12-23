import type { ByteObject } from "../bytes/byte-store";
import {
  MultipartPartsRefusedError,
  MultipartUploadMissingError,
} from "../bytes/byte-store-errors";
import { STORAGE_OPERATION } from "../constants";
import { AppError } from "../errors";
import { type Deferred, deferRefusal, deferredValue } from "./deferred-refusal";
import type { Answer } from "./keyed-answers";
import type { MediaTypeCatalogue } from "./media-types";
import { type MultipartDeps, sessionOfCall } from "./multipart-sessions";
import {
  maxUploadBytesOf,
  mediaTypeOfUpload,
  refuseSize,
} from "./object-rules";
import type { UploadAnswerOf } from "./object-uploads";
import { OBJECT_WRITE_MODE, writeObjectRow } from "./object-writes";
import { ownerOf } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { bucketAsServer } from "./server-buckets";
import { type StorageCall, scoped } from "./storage-call";
import type { Bucket, ObjectWrite } from "./storage-tables";
import {
  completedPartsOf,
  refuseUnlessOpen,
  targetOf,
  type UploadSession,
} from "./upload-sessions";

export interface CompletionDeps extends MultipartDeps {
  readonly catalogue: MediaTypeCatalogue;
}

/** The session and its bytes joined at the byte store. */
export interface JoinedUpload {
  readonly session: UploadSession;
  readonly stored: ByteObject;
}

/** A completion that already joined the bytes and then failed to write its row: the object is there, of the size declared. */
async function joinedEarlier(
  deps: CompletionDeps,
  session: UploadSession,
): Promise<ByteObject> {
  const stored = await deps.byteStore.head(session.byteKey);
  if (stored?.sizeBytes !== session.sizeBytes) {
    throw new AppError("storage_upload_session_not_found");
  }
  return stored;
}

/** Every part checked against the session, then joined into one object at the session's byte key. */
async function joinedBytes(
  deps: CompletionDeps,
  session: UploadSession,
): Promise<ByteObject> {
  const target = targetOf(session);
  try {
    const landed = await deps.byteStore.listParts(target);
    const parts = completedPartsOf(session, landed);
    return await deps.byteStore.completeMultipart(target, parts);
  } catch (error) {
    if (error instanceof MultipartPartsRefusedError) {
      throw new AppError("storage_upload_incomplete");
    }
    if (error instanceof MultipartUploadMissingError) {
      return joinedEarlier(deps, session);
    }
    throw error;
  }
}

async function joined(
  deps: CompletionDeps,
  call: StorageCall,
  id: string,
): Promise<JoinedUpload> {
  const operation = STORAGE_OPERATION.multipartComplete;
  const found = await scoped(call, operation, (tx) =>
    sessionOfCall(deps, tx, call, { id, lock: false }),
  );
  const session = refuseUnlessOpen(found, deps.now());
  const stored = await joinedBytes(deps, session);
  return { session, stored };
}

/** The row completion writes: the session's bytes, judged again against the bucket and the settings as they are now. */
function writeOf(
  deps: CompletionDeps,
  call: StorageCall,
  completion: { readonly session: UploadSession; readonly bucket: Bucket },
  stored: ByteObject,
): ObjectWrite {
  const { session, bucket } = completion;
  const { settings } = call;
  const rules = { settings, bucket, catalogue: deps.catalogue };
  const maxBytes = maxUploadBytesOf(settings, bucket);
  return {
    bucketId: bucket.id,
    name: session.name,
    ownerId: ownerOf(call.principal),
    byteKey: session.byteKey,
    size: refuseSize(stored.sizeBytes, maxBytes),
    mimeType: mediaTypeOfUpload(session.mimeType, session.name, rules),
    sha256: null,
    etag: stored.etag,
    cacheControl: session.cacheControl,
    userMetadata: session.userMetadata,
  };
}

/** The bucket the session writes into, as long as it is the same bucket: one deleted and made again under its name is another. */
async function bucketOf(
  deps: CompletionDeps,
  tx: ScopedTransaction,
  session: UploadSession,
): Promise<Bucket> {
  const bucket = await bucketAsServer(deps.tables, tx, session.bucketName);
  if (bucket.id !== session.bucketId) {
    throw new AppError("storage_upload_session_not_found");
  }
  return bucket;
}

/** Completion: the parts are checked and joined at the byte store first, outside any transaction; then, in the keyed transaction, the row is written as the caller under its rules and the limits as they are now, and the session dropped. Bytes a refused write leaves behind stay for the byte sweep. */
export function createMultipartCompletion(deps: CompletionDeps) {
  return {
    /** Run before the keyed transaction, so a retry under the same key replays the first answer even once the session is gone. */
    prepare(call: StorageCall, id: string): Promise<Deferred<JoinedUpload>> {
      return deferRefusal(() => joined(deps, call, id));
    },

    async finish(
      tx: ScopedTransaction,
      call: StorageCall,
      prepared: Deferred<JoinedUpload>,
      answerOf: UploadAnswerOf,
    ): Promise<Answer> {
      const { stored, session: joinedSession } = deferredValue(prepared);
      const session = await sessionOfCall(deps, tx, call, {
        id: joinedSession.id,
        lock: true,
      });
      const bucket = await bucketOf(deps, tx, session);
      const write = writeOf(deps, call, { session, bucket }, stored);
      const mode = session.upsert
        ? OBJECT_WRITE_MODE.overwrite
        : OBJECT_WRITE_MODE.create;
      const object = await writeObjectRow(deps.tables, tx, write, { mode });
      await tx.asService((raw) =>
        deps.tables(raw).uploadSessions.delete(session.id),
      );
      return answerOf(object, bucket);
    },
  };
}

export type MultipartCompletion = ReturnType<typeof createMultipartCompletion>;
