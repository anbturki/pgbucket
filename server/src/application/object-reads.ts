import type { ByteObjectRead, ByteRange, ByteStore } from "../bytes/byte-store";
import { ByteRangeRefusedError } from "../bytes/byte-store-errors";
import {
  STORAGE_BUCKET_ACCESS_LEVEL,
  STORAGE_OPERATION,
  type StorageOperation,
} from "../constants";
import { AppError } from "../errors";
import { refuseInvalidObjectName } from "./object-rules";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type {
  Bucket,
  ObjectListQuery,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";

export interface ObjectReadDeps {
  readonly tables: StorageTablesOf;
  readonly byteStore: ByteStore;
}

/** Which object, and whether through the public path, where a public bucket's objects need no policy. */
export interface ObjectTarget {
  readonly bucketName: string;
  readonly objectName: string;
  readonly isPublic: boolean;
}

/** A `Range` as asked (RFC 9110 section 14.1.2): `first-last`, `first-`, or the last `suffix` bytes. */
export type RangeAsked =
  | { readonly first: number; readonly last: number | null }
  | { readonly suffix: number };

export interface FoundObject {
  readonly bucket: Bucket;
  readonly object: StoredObject;
}

export interface ObjectDownload extends FoundObject {
  readonly read: ByteObjectRead;
  readonly isPartial: boolean;
}

/** The bytes a range names in an object of `size` bytes; refused when it starts at or past the end. */
function byteRangeOf(asked: RangeAsked, size: number): ByteRange {
  if ("suffix" in asked) {
    const length = Math.min(asked.suffix, size);
    if (length === 0) throw new AppError("storage_range_not_satisfiable");
    return { offset: size - length, length };
  }
  if (asked.first >= size) throw new AppError("storage_range_not_satisfiable");
  const last = Math.min(asked.last ?? size - 1, size - 1);
  return { offset: asked.first, length: last - asked.first + 1 };
}

/** The bucket as the server reads it; through the public path, any bucket but a `public_read` one is not found. */
async function bucketOf(
  deps: ObjectReadDeps,
  tx: ScopedTransaction,
  target: Pick<ObjectTarget, "bucketName" | "isPublic">,
) {
  const bucket = await tx.asService((raw) =>
    deps.tables(raw).buckets.find(target.bucketName),
  );
  const isHidden =
    target.isPublic &&
    bucket?.accessLevel !== STORAGE_BUCKET_ACCESS_LEVEL.publicRead;
  if (bucket === null || isHidden) {
    throw new AppError("storage_bucket_not_found");
  }
  return bucket;
}

async function found(
  deps: ObjectReadDeps,
  tx: ScopedTransaction,
  target: ObjectTarget,
): Promise<FoundObject> {
  refuseInvalidObjectName(target.objectName);
  const bucket = await bucketOf(deps, tx, target);
  const find = (raw: Parameters<StorageTablesOf>[0]) =>
    deps.tables(raw).objects.find(bucket.id, target.objectName);
  const object = target.isPublic ? await tx.asService(find) : await find(tx);
  if (object === null) throw new AppError("storage_object_not_found");
  return { bucket, object };
}

/** The operation a read runs under, by the path it came through. */
interface ReadOperations {
  readonly authenticated: StorageOperation;
  readonly publicRead: StorageOperation;
}

function lookup(
  deps: ObjectReadDeps,
  call: StorageCall,
  target: ObjectTarget,
  operations: ReadOperations,
) {
  const operation = target.isPublic
    ? operations.publicRead
    : operations.authenticated;
  return scoped(call, operation, (tx) => found(deps, tx, target));
}

const INFO_OPERATIONS: ReadOperations = {
  authenticated: STORAGE_OPERATION.objectInfoAuthenticated,
  publicRead: STORAGE_OPERATION.objectInfoPublic,
};

const GET_OPERATIONS: ReadOperations = {
  authenticated: STORAGE_OPERATION.objectGetAuthenticated,
  publicRead: STORAGE_OPERATION.objectGetPublic,
};

function readBytes(
  deps: ObjectReadDeps,
  object: StoredObject,
  range: ByteRange | undefined,
) {
  return deps.byteStore.get(object.byteKey, range).catch((error: unknown) => {
    if (error instanceof ByteRangeRefusedError) {
      throw new AppError("storage_range_not_satisfiable");
    }
    throw error;
  });
}

/** The bytes of a file whose row was read and whose transaction ended, so no connection waits on the byte store. */
async function bytesOfFound(
  deps: ObjectReadDeps,
  { bucket, object }: FoundObject,
  asked: RangeAsked | null,
): Promise<ObjectDownload> {
  const range = asked === null ? undefined : byteRangeOf(asked, object.size);
  const read = await readBytes(deps, object, range);
  if (read === null) throw new AppError("storage_object_not_found");
  return { bucket, object, read, isPartial: range !== undefined };
}

/** Downloads, info and lists: the bucket is read as the server (its name is not the caller's to hide), each object row under the caller's row level security; through the public path a `public_read` bucket's objects are read whoever calls, and any other bucket is not found there. */
export function createObjectReads(deps: ObjectReadDeps) {
  return {
    info: (call: StorageCall, target: ObjectTarget): Promise<FoundObject> =>
      lookup(deps, call, target, INFO_OPERATIONS),
    download: async (
      call: StorageCall,
      target: ObjectTarget,
      asked: RangeAsked | null,
    ) =>
      bytesOfFound(
        deps,
        await lookup(deps, call, target, GET_OPERATIONS),
        asked,
      ),
    bytesOf: (found: FoundObject, asked: RangeAsked | null) =>
      bytesOfFound(deps, found, asked),
    list: (call: StorageCall, bucketName: string, query: ObjectListQuery) =>
      scoped(call, STORAGE_OPERATION.objectList, async (tx) => {
        const bucket = await bucketOf(deps, tx, {
          bucketName,
          isPublic: false,
        });
        const entries = await deps.tables(tx).objects.list(bucket.id, query);
        return { bucket, entries };
      }),
  };
}

export type ObjectReads = ReturnType<typeof createObjectReads>;
