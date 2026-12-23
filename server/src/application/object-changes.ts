import { AppError } from "../errors";
import type { MediaTypeCatalogue } from "./media-types";
import { refuseIntoBucket, refuseInvalidObjectName } from "./object-rules";
import { type ObjectWriteRule, writeObjectRow } from "./object-writes";
import { ownerOf } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { bucketAsServer } from "./server-buckets";
import type { StorageCall } from "./storage-call";
import type {
  Bucket,
  ObjectWrite,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";

export interface ObjectChangeDeps {
  readonly tables: StorageTablesOf;
  readonly catalogue: MediaTypeCatalogue;
}

/** A file and where it goes: another name, another bucket, or both. */
export interface ObjectTransfer {
  readonly bucketName: string;
  readonly sourceName: string;
  readonly destinationBucketName: string;
  readonly destinationName: string;
}

export interface ObjectCopy extends ObjectTransfer {
  readonly rule: ObjectWriteRule;
}

/** One object as it now is, and the bucket it is in. */
export interface ChangedObject {
  readonly object: StoredObject;
  readonly bucket: Bucket;
}

export interface DeletedObjects {
  readonly bucket: Bucket;
  readonly deleted: readonly StoredObject[];
}

interface TransferEnds {
  readonly source: StoredObject;
  readonly destination: Bucket;
}

/** Both names checked, the source read under the caller's row level security, and the destination's limits met. */
async function endsOf(
  deps: ObjectChangeDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  transfer: ObjectTransfer,
): Promise<TransferEnds> {
  refuseInvalidObjectName(transfer.sourceName);
  refuseInvalidObjectName(transfer.destinationName);
  const from = await bucketAsServer(deps.tables, tx, transfer.bucketName);
  const destination = await bucketAsServer(
    deps.tables,
    tx,
    transfer.destinationBucketName,
  );
  const objects = deps.tables(tx).objects;
  const source = await objects.find(from.id, transfer.sourceName);
  if (source === null) throw new AppError("storage_object_not_found");
  const rules = {
    settings: call.settings,
    bucket: destination,
    catalogue: deps.catalogue,
  };
  refuseIntoBucket(source, rules);
  return { source, destination };
}

/** The copy's row: the source's bytes and facts, its caching and custom metadata too, under the caller as owner. */
function copyWriteOf(
  call: StorageCall,
  ends: TransferEnds,
  name: string,
): ObjectWrite {
  const { source, destination } = ends;
  return {
    bucketId: destination.id,
    name,
    ownerId: ownerOf(call.principal),
    byteKey: source.byteKey,
    size: source.size,
    mimeType: source.mimeType,
    sha256: source.sha256,
    etag: source.etag,
    cacheControl: source.cacheControl,
    userMetadata: source.userMetadata,
  };
}

async function move(
  deps: ObjectChangeDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  transfer: ObjectTransfer,
): Promise<ChangedObject> {
  const { source, destination } = await endsOf(deps, tx, call, transfer);
  const to = { bucketId: destination.id, name: transfer.destinationName };
  const moved = await deps.tables(tx).objects.move(source, to);
  if (moved === null) throw new AppError("storage_object_not_found");
  return { object: moved, bucket: destination };
}

async function copy(
  deps: ObjectChangeDeps,
  tx: ScopedTransaction,
  call: StorageCall,
  request: ObjectCopy,
): Promise<ChangedObject> {
  const ends = await endsOf(deps, tx, call, request);
  const write = copyWriteOf(call, ends, request.destinationName);
  const copied = await writeObjectRow(deps.tables, tx, write, request.rule);
  return { object: copied, bucket: ends.destination };
}

/** The rows of `names` the caller may delete, deleted; their bytes stay for the byte sweep. */
async function remove(
  deps: ObjectChangeDeps,
  tx: ScopedTransaction,
  request: { readonly bucketName: string; readonly names: readonly string[] },
): Promise<DeletedObjects> {
  const bucket = await bucketAsServer(deps.tables, tx, request.bucketName);
  const unique = [...new Set(request.names)];
  const objects = deps.tables(tx).objects;
  const deleted = await objects.deleteNamed(bucket.id, unique);
  return { bucket, deleted };
}

/** Moves, copies and deletes: each statement under the caller's row level security, in the transaction a keyed answer holds. A move renames the row and a copy writes a row pointing at the same bytes, so no byte is read or written; a delete drops rows alone. */
export function createObjectChanges(deps: ObjectChangeDeps) {
  return {
    move: (
      tx: ScopedTransaction,
      call: StorageCall,
      transfer: ObjectTransfer,
    ) => move(deps, tx, call, transfer),
    copy: (tx: ScopedTransaction, call: StorageCall, request: ObjectCopy) =>
      copy(deps, tx, call, request),
    async removeOne(
      tx: ScopedTransaction,
      target: { readonly bucketName: string; readonly name: string },
    ): Promise<DeletedObjects> {
      refuseInvalidObjectName(target.name);
      const names = [target.name];
      const removed = await remove(deps, tx, { ...target, names });
      if (!removed.deleted.length) {
        throw new AppError("storage_object_not_found");
      }
      return removed;
    },
    removeMany: (
      tx: ScopedTransaction,
      request: {
        readonly bucketName: string;
        readonly names: readonly string[];
      },
    ) => remove(deps, tx, request),
  };
}

export type ObjectChanges = ReturnType<typeof createObjectChanges>;
