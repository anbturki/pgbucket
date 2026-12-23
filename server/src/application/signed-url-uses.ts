// The checking order follows supabase/storage (src/storage/object.ts verifyObjectSignature and
// src/http/routes/object/uploadSignedObject.ts, commit be3cecb4), Apache License 2.0; changed
// see NOTICE.
import {
  STORAGE_OPERATION,
  STORAGE_SIGNED_URL_SCOPE,
  type StorageOperation,
  type StorageSignedUrlScope,
} from "../constants";
import { AppError } from "../errors";
import type { DatabaseQuery } from "./database-pool";
import type { ObjectDownload, ObjectReads, RangeAsked } from "./object-reads";
import type { ObjectUploads, UploadAnswerOf } from "./object-uploads";
import { OBJECT_WRITE_MODE } from "./object-writes";
import { signedOwnerPrincipalOf } from "./principal";
import {
  refuseOtherPath,
  refuseOutsideUploadClaims,
  signedUrlRefusal,
} from "./signed-url-rules";
import {
  type SignedUrlClaims,
  SignedUrlRefusedError,
  type SignedUrlTokens,
} from "./signed-url-tokens";
import { type StorageCall, scoped } from "./storage-call";
import type { Bucket, StorageTablesOf } from "./storage-tables";

export interface SignedUrlUseDeps {
  readonly tables: StorageTablesOf;
  readonly tokens: SignedUrlTokens;
  readonly uploads: Pick<ObjectUploads, "upload">;
  readonly reads: Pick<ObjectReads, "bytesOf">;
  readonly now: () => Date;
}

/** One file a signed URL names. */
export interface SignedTarget {
  readonly bucketName: string;
  readonly objectName: string;
}

/** What an upload through a signed URL sent: the file it names, the token, its declared type, caching, metadata and size, and its body. */
export interface SignedUploadSent {
  readonly target: SignedTarget;
  readonly token: string;
  readonly contentType: string | null;
  readonly cacheControl: string | null;
  readonly metadata: unknown;
  readonly sizeBytes: number | null;
  readonly body: ReadableStream<Uint8Array>;
}

interface Opening {
  readonly token: string;
  readonly target: SignedTarget;
  readonly scope: StorageSignedUrlScope;
}

/** The token checked against the signing keys, this action and this very path, and the bucket still the one it was signed for. */
async function opened(
  deps: SignedUrlUseDeps,
  raw: DatabaseQuery,
  opening: Opening,
): Promise<{ readonly claims: SignedUrlClaims; readonly bucket: Bucket }> {
  const tables = deps.tables(raw);
  const expected = { scope: opening.scope, now: deps.now() };
  const keyOf = (id: string) => tables.signingKeys.find(id);
  const claims = await deps.tokens
    .verify(opening.token, keyOf, expected)
    .catch((error: unknown) => {
      if (error instanceof SignedUrlRefusedError) {
        throw signedUrlRefusal(error.refusal);
      }
      throw error;
    });
  const { bucketName, objectName } = opening.target;
  refuseOtherPath(claims, bucketName, objectName);
  const bucket = await tables.buckets.find(bucketName);
  if (bucket === null || bucket.id !== claims.bucketId) {
    throw signedUrlRefusal("invalid");
  }
  return { claims, bucket };
}

/** Work as the server's own login: a signed URL is the caller's whole right to its file. */
function asServer<T>(
  call: StorageCall,
  operation: StorageOperation,
  work: (raw: DatabaseQuery) => Promise<T>,
): Promise<T> {
  return scoped(call, operation, (tx) => tx.asService(work));
}

/** The file a download URL names: its row read as the server, its bytes once that transaction ended. */
async function download(
  deps: SignedUrlUseDeps,
  call: StorageCall,
  opening: { readonly token: string; readonly target: SignedTarget },
  asked: RangeAsked | null,
): Promise<ObjectDownload> {
  const scope = STORAGE_SIGNED_URL_SCOPE.download;
  const operation = STORAGE_OPERATION.objectGetSigned;
  const found = await asServer(call, operation, async (raw) => {
    const checking = { ...opening, scope };
    const { bucket, claims } = await opened(deps, raw, checking);
    const { objectName } = opening.target;
    const object = await deps.tables(raw).objects.find(bucket.id, objectName);
    const isSignedFile = object !== null && object.id === claims.objectId;
    if (!isSignedFile) throw new AppError("storage_object_not_found");
    return { bucket, object };
  });
  return deps.reads.bytesOf(found, asked);
}

/** The call an upload through a signed URL runs as: the user it was signed for, so row level security judges the row as it stands now (a name free at signing may hold another user's file by now); a URL signed by a key alone keeps the server's own login. Its idempotency key is scoped to the URL's file. Differs from supabase/storage, which writes as its superuser. */
function signedUploadCall(
  call: StorageCall,
  claims: SignedUrlClaims,
): StorageCall {
  const principal = signedOwnerPrincipalOf(call.principal.caller, claims.owner);
  return { ...call, principal, signedPath: claims.url };
}

/** One upload through an upload URL: the token checked, its size and type bound, then the plain upload, which still meets the bucket's and the server's limits. */
async function upload(
  deps: SignedUrlUseDeps,
  call: StorageCall,
  sent: SignedUploadSent,
  answerOf: (claims: SignedUrlClaims) => UploadAnswerOf,
) {
  const { target, token } = sent;
  const scope = STORAGE_SIGNED_URL_SCOPE.upload;
  const operation = STORAGE_OPERATION.objectUploadSigned;
  const { claims } = await asServer(call, operation, (raw) =>
    opened(deps, raw, { token, target, scope }),
  );
  refuseOutsideUploadClaims(claims, sent);
  const mode = claims.upsert
    ? OBJECT_WRITE_MODE.overwrite
    : OBJECT_WRITE_MODE.create;
  const request = {
    ...target,
    rule: { mode },
    contentType: sent.contentType,
    cacheControl: sent.cacheControl,
    metadata: sent.metadata,
    sizeBytes: sent.sizeBytes,
    body: sent.body,
  };
  return deps.uploads.upload(
    signedUploadCall(call, claims),
    request,
    answerOf(claims),
  );
}

/** Using a signed URL: checked only here, then read as the server or written as its owner. */
export function createSignedUrlUses(deps: SignedUrlUseDeps) {
  return {
    download: (
      call: StorageCall,
      opening: { readonly token: string; readonly target: SignedTarget },
      asked: RangeAsked | null,
    ) => download(deps, call, opening, asked),
    upload: (
      call: StorageCall,
      sent: SignedUploadSent,
      answerOf: (claims: SignedUrlClaims) => UploadAnswerOf,
    ) => upload(deps, call, sent, answerOf),
  };
}

export type SignedUrlUses = ReturnType<typeof createSignedUrlUses>;
