import { STORAGE_OPERATION } from "../constants";
import { AppError } from "../errors";
import {
  type BucketInput,
  type BucketRuleContext,
  bucketChangeOf,
  newBucketFieldsOf,
  refuseReservedName,
} from "./bucket-rules";
import type { MediaTypeCatalogue } from "./media-types";
import { ownerOf } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type {
  Bucket,
  DeletePage,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";

export interface BucketUseCaseDeps {
  readonly tables: StorageTablesOf;
  readonly catalogue: MediaTypeCatalogue;
  readonly now: () => Date;
}

export interface BucketPage {
  readonly after: string | null;
  readonly limit: number;
}

/** A bucket's name and the fields a request sets on it. */
export interface BucketRequest {
  readonly name: string;
  readonly input: BucketInput;
}

/** One page of an empty: the files under `prefix` after the cursor's name, at most `limit` of them. */
export interface EmptyRequest {
  readonly name: string;
  readonly page: DeletePage;
}

export interface EmptiedPage {
  readonly bucket: Bucket;
  readonly deleted: readonly StoredObject[];
  /** The names the page read, at most `limit + 1`: more follow when it read past `limit`. */
  readonly considered: readonly string[];
}

function contextOf(
  deps: BucketUseCaseDeps,
  call: StorageCall,
): BucketRuleContext {
  return {
    settings: call.settings,
    principal: call.principal,
    catalogue: deps.catalogue,
  };
}

async function mustFind(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  name: string,
): Promise<Bucket> {
  const bucket = await deps.tables(tx).buckets.find(name);
  if (bucket === null) throw new AppError("storage_bucket_not_found");
  return bucket;
}

/** The bucket's uploads past their life, which would otherwise hold it. */
async function clearStaleUploads(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  bucket: Bucket,
): Promise<void> {
  const now = deps.now();
  await tx.asService(async (raw) => {
    const tables = deps.tables(raw);
    await tables.uploadSessions.deleteStaleOfBucket(bucket.id, now);
    await tables.resumableUploads.deleteStaleOfBucket(bucket.id, now);
  });
}

/** Only an empty bucket goes, whoever may see its files: a row hidden from the caller still holds it, and so does an upload still open on it. Its access rules go with it, dropped by the server's login, which owns them. */
async function remove(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  name: string,
): Promise<Bucket> {
  const bucket = await mustFind(deps, tx, name);
  const holdsFiles = await tx.asService((raw) =>
    deps.tables(raw).objects.exists(bucket.id),
  );
  if (holdsFiles) throw new AppError("storage_bucket_not_empty");
  await clearStaleUploads(deps, tx, bucket);
  const deleted = await deps.tables(tx).buckets.delete(name);
  if (!deleted) throw new AppError("storage_bucket_not_found");
  await tx.asService((raw) => deps.tables(raw).policies.deleteAll(bucket.id));
  return bucket;
}

/** One bounded page of an empty: the rows the caller may delete among at most `limit` names, so no request holds a transaction over a whole bucket; the caller resumes from the page's cursor. Their bytes stay for the byte sweep. */
async function empty(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  request: EmptyRequest,
): Promise<EmptiedPage> {
  const bucket = await mustFind(deps, tx, request.name);
  const objects = deps.tables(tx).objects;
  const page = await objects.deletePage(bucket.id, request.page);
  return { bucket, ...page };
}

async function update(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  request: BucketRequest,
) {
  const change = bucketChangeOf(request.input, contextOf(deps, call));
  const bucket = await deps.tables(tx).buckets.update(request.name, change);
  if (bucket === null) throw new AppError("storage_bucket_not_found");
  return bucket;
}

async function create(
  deps: BucketUseCaseDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  request: BucketRequest,
) {
  refuseReservedName(request.name);
  const fields = newBucketFieldsOf(request.input, contextOf(deps, call));
  const owner = ownerOf(call.principal);
  const buckets = deps.tables(tx).buckets;
  return buckets.create(request.name, fields, owner);
}

/** Buckets: each statement under the caller's row level security, every limit judged against the server's settings. */
export function createBucketUseCases(deps: BucketUseCaseDeps) {
  return {
    create: (
      tx: ScopedTransaction,
      call: StorageCall,
      request: BucketRequest,
    ) => create(deps, tx, call, request),
    list: (call: StorageCall, page: BucketPage) =>
      scoped(call, STORAGE_OPERATION.bucketList, (tx) =>
        deps.tables(tx).buckets.list(page.after, page.limit),
      ),
    get: (call: StorageCall, name: string) =>
      scoped(call, STORAGE_OPERATION.bucketGet, (tx) =>
        mustFind(deps, tx, name),
      ),
    update: (
      tx: ScopedTransaction,
      call: StorageCall,
      request: BucketRequest,
    ) => update(deps, tx, call, request),
    remove: (tx: ScopedTransaction, name: string) => remove(deps, tx, name),
    empty: (tx: ScopedTransaction, request: EmptyRequest) =>
      empty(deps, tx, request),
  };
}

export type BucketUseCases = ReturnType<typeof createBucketUseCases>;
