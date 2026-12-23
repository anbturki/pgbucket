// The signing order follows supabase/storage (src/storage/object.ts signObjectUrl,
// signObjectUrls and signUploadObjectUrl, commit be3cecb4), Apache License 2.0; changed: see NOTICE.
import {
  STORAGE_OPERATION,
  STORAGE_SIGNED_URL_SCOPE,
  type StorageSignedUrlScope,
} from "../constants";
import { AppError } from "../errors";
import type { DatabaseQuery } from "./database-pool";
import { refuseInvalidObjectName } from "./object-rules";
import type { ObjectUploads, UploadProbe } from "./object-uploads";
import { OBJECT_WRITE_MODE } from "./object-writes";
import { ownerOf } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { bucketAsServer } from "./server-buckets";
import { boundContentTypeOf, expiryOf, signedPathOf } from "./signed-url-rules";
import type {
  SignedUrlClaims,
  SignedUrlTokens,
  SigningKey,
} from "./signed-url-tokens";
import type { SignedTarget } from "./signed-url-uses";
import { type StorageCall, scoped } from "./storage-call";
import type { StorageTablesOf } from "./storage-tables";

export interface SignedUrlDeps {
  readonly tables: StorageTablesOf;
  readonly tokens: SignedUrlTokens;
  readonly uploads: Pick<ObjectUploads, "admitted">;
  readonly now: () => Date;
  readonly newId: () => string;
}

export interface SignedToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** An upload URL's bounds as asked: replace or create, and what the file may be. */
export interface UploadSigning {
  readonly upsert: boolean;
  readonly contentType: string | null;
  readonly maxSizeBytes: number | null;
}

/** One name of a batch: its token, or `null` for a file that is not there or the caller may not read. */
export interface SignedName {
  readonly name: string;
  readonly signed: SignedToken | null;
}

export interface SignedBatch {
  readonly bucketName: string;
  readonly names: readonly string[];
}

export interface UploadAsked {
  readonly upload: UploadSigning;
  readonly seconds: number | null;
}

interface Signing {
  readonly scope: StorageSignedUrlScope;
  readonly bucketId: string;
  readonly target: SignedTarget;
  readonly objectId: string | null;
  readonly upload: UploadSigning | null;
  readonly expiresAt: Date;
}

/** The newest key, made once on first use. */
async function currentKey(
  deps: SignedUrlDeps,
  raw: DatabaseQuery,
): Promise<SigningKey> {
  const keys = deps.tables(raw).signingKeys;
  const current = await keys.current();
  if (current !== null) return current;
  const made = { id: deps.newId(), secret: deps.tokens.newSecret() };
  return keys.addFirst(made);
}

function keyOf(
  deps: SignedUrlDeps,
  tx: ScopedTransaction,
): Promise<SigningKey> {
  return tx.asService((raw) => currentKey(deps, raw));
}

function tokenOf(
  deps: SignedUrlDeps,
  call: StorageCall,
  key: SigningKey,
  signing: Signing,
): Promise<string> {
  const { target, upload } = signing;
  const claims: SignedUrlClaims = {
    scope: signing.scope,
    bucketId: signing.bucketId,
    url: signedPathOf(target.bucketName, target.objectName),
    objectId: signing.objectId,
    expiresAt: signing.expiresAt,
    owner: upload === null ? null : ownerOf(call.principal),
    upsert: upload?.upsert ?? false,
    contentType: upload?.contentType ?? null,
    maxSizeBytes: upload?.maxSizeBytes ?? null,
  };
  return deps.tokens.sign(claims, key, deps.now());
}

/** A download URL for one file the caller may read now, under its own read rules: the policy is judged here, once. */
function signDownload(
  deps: SignedUrlDeps,
  call: StorageCall,
  target: SignedTarget,
  askedSeconds: number | null,
): Promise<SignedToken> {
  refuseInvalidObjectName(target.objectName);
  const expiresAt = expiryOf(call.settings, askedSeconds, deps.now());
  return scoped(call, STORAGE_OPERATION.objectSign, async (tx) => {
    const bucket = await bucketAsServer(deps.tables, tx, target.bucketName);
    const objects = deps.tables(tx).objects;
    const object = await objects.find(bucket.id, target.objectName);
    if (object === null) throw new AppError("storage_object_not_found");
    const key = await keyOf(deps, tx);
    const token = await tokenOf(deps, call, key, {
      scope: STORAGE_SIGNED_URL_SCOPE.download,
      bucketId: bucket.id,
      target,
      objectId: object.id,
      upload: null,
      expiresAt,
    });
    return { token, expiresAt };
  });
}

/** Download URLs for each name the caller may read, in the order asked; any other name gets none, as supabase/storage's `signObjectUrls`. */
function signDownloads(
  deps: SignedUrlDeps,
  call: StorageCall,
  batch: SignedBatch,
  askedSeconds: number | null,
): Promise<readonly SignedName[]> {
  const expiresAt = expiryOf(call.settings, askedSeconds, deps.now());
  return scoped(call, STORAGE_OPERATION.objectSignMany, async (tx) => {
    const bucket = await bucketAsServer(deps.tables, tx, batch.bucketName);
    const objects = deps.tables(tx).objects;
    const found = await objects.idsByName(bucket.id, batch.names);
    const key = await keyOf(deps, tx);
    const signed: SignedName[] = [];
    for (const name of batch.names) {
      const objectId = found.get(name);
      if (objectId === undefined) {
        signed.push({ name, signed: null });
        continue;
      }
      const token = await tokenOf(deps, call, key, {
        scope: STORAGE_SIGNED_URL_SCOPE.download,
        bucketId: bucket.id,
        target: { bucketName: batch.bucketName, objectName: name },
        objectId,
        upload: null,
        expiresAt,
      });
      signed.push({ name, signed: { token, expiresAt } });
    }
    return signed;
  });
}

/** An upload URL, signed only once the caller's own upload would be admitted: its rules, the bucket's limits and the bounds asked (supabase/storage signs after `canUpload`). */
async function signUpload(
  deps: SignedUrlDeps,
  call: StorageCall,
  target: SignedTarget,
  asked: UploadAsked,
): Promise<SignedToken> {
  const expiresAt = expiryOf(call.settings, asked.seconds, deps.now());
  const contentType = boundContentTypeOf(asked.upload.contentType);
  const upload = { ...asked.upload, contentType };
  const mode = upload.upsert
    ? OBJECT_WRITE_MODE.overwrite
    : OBJECT_WRITE_MODE.create;
  const probe: UploadProbe = {
    ...target,
    rule: { mode },
    contentType,
    cacheControl: null,
    metadata: null,
    sizeBytes: upload.maxSizeBytes ?? 0,
  };
  const bucket = await deps.uploads.admitted(call, probe);
  return scoped(call, STORAGE_OPERATION.objectSignUploadUrl, async (tx) => {
    const key = await keyOf(deps, tx);
    const token = await tokenOf(deps, call, key, {
      scope: STORAGE_SIGNED_URL_SCOPE.upload,
      bucketId: bucket.id,
      target,
      objectId: null,
      upload,
      expiresAt,
    });
    return { token, expiresAt };
  });
}

/** Every key goes and a fresh one comes, so every URL signed before is refused. */
async function rotate(
  deps: SignedUrlDeps,
  tx: ScopedTransaction,
): Promise<Date> {
  const rotatedAt = deps.now();
  await tx.asService(async (raw) => {
    const keys = deps.tables(raw).signingKeys;
    await keys.deleteAll();
    await keys.add({
      id: deps.newId(),
      secret: deps.tokens.newSecret(),
    });
  });
  return rotatedAt;
}

/** Signing URLs: a token bound to the bucket, the file and the action, signed once the caller's rules admitted it. Using one is `createSignedUrlUses`. */
export function createSignedUrls(deps: SignedUrlDeps) {
  return {
    signDownload: (
      call: StorageCall,
      target: SignedTarget,
      seconds: number | null,
    ) => signDownload(deps, call, target, seconds),
    signDownloads: (
      call: StorageCall,
      batch: SignedBatch,
      seconds: number | null,
    ) => signDownloads(deps, call, batch, seconds),
    signUpload: (call: StorageCall, target: SignedTarget, asked: UploadAsked) =>
      signUpload(deps, call, target, asked),
    rotate: (tx: ScopedTransaction) => rotate(deps, tx),
  };
}

export type SignedUrls = ReturnType<typeof createSignedUrls>;
