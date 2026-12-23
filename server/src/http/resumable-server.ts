// The hooks (naming, metadata, creation, completion, the id in the URL) follow
// supabase/storage's TUS route (src/http/routes/tus/index.ts and lifecycle.ts, commit
// be3cecb4), Apache License 2.0; changed: see NOTICE.

import { Server, type Upload } from "@tus/server";
import type { DataStore, Locker } from "@tus/utils";
import type { DatabasePool } from "../application/database-pool";
import type { ResumableLifecycle } from "../application/resumable-lifecycle";
import { uuidOfByteKey } from "../bytes/byte-key";
import {
  HTTP_METHOD,
  STORAGE_CACHE_DIRECTIVE,
  STORAGE_OPERATION,
  STORAGE_PATH_PREFIX,
  type StorageOperation,
} from "../constants";
import { AppError } from "../errors";
import { upsertAskedOf } from "./object-headers";
import type { ResumableExchanges } from "./resumable-exchange";
import { ResumableModel } from "./resumable-model";

export interface ResumableServerDeps {
  readonly dataStore: DataStore;
  readonly lifecycle: ResumableLifecycle;
  readonly exchanges: ResumableExchanges;
  /** Each request's lock on its upload. */
  readonly lockerOf: (pool: DatabasePool) => Locker;
  readonly newByteKey: () => string;
  /** The published path the uploads live under, `/upload/resumable` below the prefix. */
  readonly path: string;
}

/** What each method does to an upload, as `storage.operation()` reads it. */
const OPERATION_BY_METHOD: Readonly<Record<string, StorageOperation>> = {
  [HTTP_METHOD.head]: STORAGE_OPERATION.tusUploadGet,
  [HTTP_METHOD.patch]: STORAGE_OPERATION.tusUploadPart,
  [HTTP_METHOD.delete]: STORAGE_OPERATION.tusUploadDelete,
};

/** The URL's id is the byte key's uuid: where bytes are kept is never sent. */
function uploadUrlOf(path: string, byteKey: string): string {
  const uuid = uuidOfByteKey(byteKey);
  return `${STORAGE_PATH_PREFIX}${path}/${uuid}`;
}

/** `Upload-Metadata` checked; a missing or refused field is 422, as a JSON body's would be. */
function metadataOf(upload: Upload) {
  const checked = ResumableModel.metadata.safeParse(upload.metadata ?? {});
  if (checked.success) return checked.data;
  throw new AppError("unprocessable");
}

/** The custom metadata's JSON text, as supabase/storage's `metadata` key carries it; the use case judges its shape. */
function customMetadataOf(text: string | null | undefined): unknown {
  if (text === null || text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("storage_metadata_invalid");
  }
}

function cacheControlOf(seconds: string | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null;
  return `${STORAGE_CACHE_DIRECTIVE.maxAge}=${seconds}`;
}

async function onCreate(
  deps: ResumableServerDeps,
  request: Request,
  upload: Upload,
) {
  const exchange = deps.exchanges.of(request);
  const metadata = metadataOf(upload);
  if (upload.size === undefined) throw new AppError("storage_length_required");
  const begun = await deps.lifecycle.begin(exchange.call, {
    byteKey: upload.id,
    bucketName: metadata.bucketName,
    objectName: metadata.objectName,
    contentType: metadata.contentType ?? null,
    cacheControl: cacheControlOf(metadata.cacheControl),
    metadata: customMetadataOf(metadata.metadata),
    sizeBytes: upload.size,
    upsert: upsertAskedOf(request),
  });
  exchange.upload = begun;
  return {
    metadata: {
      bucketName: metadata.bucketName,
      objectName: metadata.objectName,
      contentType: begun.mimeType,
      cacheControl: begun.cacheControl,
    },
  };
}

/** Every request but a creation reaches only the caller's own upload, before any lock or byte. */
async function onIncoming(
  deps: ResumableServerDeps,
  request: Request,
  id: string,
) {
  const operation = OPERATION_BY_METHOD[request.method];
  if (operation === undefined) return;
  const exchange = deps.exchanges.of(request);
  exchange.upload = await deps.lifecycle.reach(exchange.call, id, operation);
}

/**
 * `@tus/server` on the byte store's TUS data store (TUS 1.0.0: Creation,
 * Creation With Upload, Expiration, Termination). The hooks take each
 * request's caller from its exchange: creation names a fresh byte key and
 * probes the write as the caller, every other request reaches only the
 * caller's own upload, the last byte writes the object row. A finished
 * upload is never terminated (its bytes are an object's). CORS stays off
 * here: the handler's own (`storage-cors.ts`) replaces the library's headers.
 */
export function createResumableServer(deps: ResumableServerDeps): Server {
  const { exchanges } = deps;
  return new Server({
    path: deps.path,
    datastore: deps.dataStore,
    disableTerminationForFinishedUploads: true,
    allowedOrigins: () => false,
    locker: (request) => deps.lockerOf(exchanges.of(request).pool),
    namingFunction: () => deps.newByteKey(),
    getFileIdFromRequest: (request) =>
      exchanges.of(request).byteKey ?? undefined,
    generateUrl: (_request, { id }) => uploadUrlOf(deps.path, id),
    onIncomingRequest: (request, id) => onIncoming(deps, request, id),
    onUploadCreate: (request, upload) => onCreate(deps, request, upload),
    async onUploadFinish(request, upload) {
      await deps.lifecycle.finish(exchanges.of(request).call, upload.id);
      return {};
    },
    onResponseError(request, error) {
      if (!(error instanceof Error)) return undefined;
      const exchange = exchanges.of(request);
      exchange.failure ??= error;
      return undefined;
    },
  });
}
