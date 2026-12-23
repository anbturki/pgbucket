import type {
  STORAGE_LIST_ENTRY_KIND,
  StorageBucketAccessLevel,
  StoragePolicyOperation,
  StoragePolicyRole,
  StoragePolicyTemplate,
} from "../constants";
import type { JsonValue } from "../errors";
import type { DatabaseQuery } from "./database-pool";
import type { ObjectMetadata } from "./object-metadata";
import type { ResumableUploadRows } from "./resumable-rows";
import type { SigningKey } from "./signed-url-tokens";
import type { UploadSessionRows } from "./upload-sessions";

export interface Bucket {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly accessLevel: StorageBucketAccessLevel;
  /** `null`: the server's `maxFileSizeBytes` alone. */
  readonly fileSizeLimit: number | null;
  /** Empty: any type the server's settings take. */
  readonly allowedMimeTypes: readonly string[];
  readonly corsOrigins: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What a bucket's create or update sets. */
export interface BucketFields {
  readonly accessLevel: StorageBucketAccessLevel;
  readonly fileSizeLimit: number | null;
  readonly allowedMimeTypes: readonly string[];
  readonly corsOrigins: readonly string[];
}

export interface StoredObject {
  readonly id: string;
  readonly bucketId: string;
  readonly name: string;
  readonly ownerId: string | null;
  /** `<installation id>/<uuid>`: never sent to a caller. */
  readonly byteKey: string;
  readonly size: number;
  readonly mimeType: string;
  readonly sha256: string | null;
  readonly etag: string | null;
  /** The `Cache-Control` its upload stored; `null`: the download path's own. */
  readonly cacheControl: string | null;
  readonly userMetadata: ObjectMetadata | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One object row as an upload writes it. */
export interface ObjectWrite {
  readonly bucketId: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly byteKey: string;
  readonly size: number;
  readonly mimeType: string;
  readonly sha256: string | null;
  readonly etag: string | null;
  readonly cacheControl: string | null;
  readonly userMetadata: ObjectMetadata | null;
}

export interface ObjectListQuery {
  /** Names starting with it; `""` for the whole bucket. */
  readonly prefix: string;
  /** Names sharing the text up to it after the prefix fold into one folder; `null` lists every object. */
  readonly delimiter: string | null;
  /** Entries whose name after the prefix starts with it, any letter case; `""` for every one. */
  readonly search: string;
  /** Entries after this name, in name order. */
  readonly after: string | null;
  readonly limit: number;
}

export type ObjectListEntry =
  | {
      readonly kind: typeof STORAGE_LIST_ENTRY_KIND.folder;
      readonly name: string;
    }
  | {
      readonly kind: typeof STORAGE_LIST_ENTRY_KIND.object;
      readonly name: string;
      readonly object: StoredObject;
    };

export interface BucketRows {
  /** Refuses `storage_bucket_already_exists`, or `storage_access_denied` when no policy admits the row. */
  create(
    name: string,
    fields: BucketFields,
    ownerId: string | null,
  ): Promise<Bucket>;
  /** Newest first, after the bucket with id `after`. */
  list(after: string | null, limit: number): Promise<readonly Bucket[]>;
  find(name: string): Promise<Bucket | null>;
  /** `null` when no row the caller may change has the name. */
  update(name: string, fields: Partial<BucketFields>): Promise<Bucket | null>;
  /** `false` when no row the caller may delete has the name. */
  delete(name: string): Promise<boolean>;
  /** Whether the bucket `name` lists `origin` in its `cors_origins`, exactly as stored; with no name, whether any bucket does. */
  listsOrigin(name: string | null, origin: string): Promise<boolean>;
}

/** Which file a statement names: its bucket and its name. */
export interface ObjectKey {
  readonly bucketId: string;
  readonly name: string;
}

/** One page of a bounded delete: names under `prefix` after `after`, in name order. */
export interface DeletePage {
  readonly prefix: string;
  readonly after: string | null;
  readonly limit: number;
}

export interface DeletedPage {
  /** The names the page read, in name order, at most `limit + 1`: the extra one only says more follow. */
  readonly considered: readonly string[];
  readonly deleted: readonly StoredObject[];
}

/** Every delete here drops rows alone; their bytes stay for the byte sweep. */
export interface ObjectRows {
  /** Refuses `storage_object_already_exists`, or `storage_access_denied`. Reads nothing back: an insert that reads its row also needs a read rule (PostgreSQL 18 docs, CREATE POLICY), so an upload rule alone lets an upload in, as supabase/storage's does. */
  insert(write: ObjectWrite): Promise<void>;
  /** A new row, or the existing one pointed at the new bytes, its version moved. */
  upsert(write: ObjectWrite): Promise<StoredObject>;
  /** The existing row pointed at the new bytes, its version moved, only when its etag is one of `etags` (`null`: any); `null` when no row the caller may change matches. */
  replace(
    write: ObjectWrite,
    etags: readonly string[] | null,
  ): Promise<StoredObject | null>;
  find(bucketId: string, name: string): Promise<StoredObject | null>;
  /** The row id of each of `names` the bucket holds that the caller may read, by name. */
  idsByName(
    bucketId: string,
    names: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  /** Whether the bucket holds any row at all, whoever may see it. */
  exists(bucketId: string): Promise<boolean>;
  list(
    bucketId: string,
    query: ObjectListQuery,
  ): Promise<readonly ObjectListEntry[]>;
  /** The row renamed or moved to another bucket, its bytes untouched; `null` when the caller may not see it. Refuses `storage_object_already_exists`. */
  move(from: ObjectKey, to: ObjectKey): Promise<StoredObject | null>;
  /** The rows of `names` the caller may delete, deleted. */
  deleteNamed(
    bucketId: string,
    names: readonly string[],
  ): Promise<readonly StoredObject[]>;
  /** At most `limit` rows of the page the caller may delete, deleted. */
  deletePage(bucketId: string, page: DeletePage): Promise<DeletedPage>;
}

/** One access rule on a bucket's files, as `storage.objects` holds it. */
export interface StoredPolicy {
  /** The rule's own part of its name (`STORAGE_POLICY_NAME`). */
  readonly id: string;
  readonly template: StoragePolicyTemplate;
  readonly operation: StoragePolicyOperation;
  readonly roles: readonly StoragePolicyRole[];
  /** The condition as the request wrote it. */
  readonly expression: string;
}

/** A rule to make: the condition as written and as the server reads it (`compiledConditionOf`). */
export interface PolicyWrite extends StoredPolicy {
  readonly bucketId: string;
  readonly condition: string;
}

export interface PolicyRows {
  /** The bucket's rules, newest first, after the rule with id `after`. */
  list(
    bucketId: string,
    after: string | null,
    limit: number,
  ): Promise<readonly StoredPolicy[]>;
  /** The server compiles the rule; refuses `storage_policy_invalid` when it does not, or when the rule reaches anything but the file's own row and the storage helpers. */
  create(write: PolicyWrite): Promise<StoredPolicy>;
  /** `false` when the bucket holds no rule with the id. */
  delete(bucketId: string, id: string): Promise<boolean>;
  /** Every rule of the bucket, as it goes. */
  deleteAll(bucketId: string): Promise<void>;
}

/** Whose record, and for which request: a key is scoped to its caller, method and route. */
export interface IdempotencyRecordId {
  readonly caller: string;
  readonly method: string;
  readonly route: string;
  readonly key: string;
}

export interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly status: number;
  readonly body: JsonValue;
}

export interface IdempotencyRows {
  /** Takes the key for this transaction without waiting; `false` when another request holds it. */
  lock(id: IdempotencyRecordId): Promise<boolean>;
  /** The live record; one past `expiresAt` reads as none. */
  find(id: IdempotencyRecordId, now: Date): Promise<IdempotencyRecord | null>;
  save(
    id: IdempotencyRecordId,
    record: IdempotencyRecord,
    expiresAt: Date,
  ): Promise<void>;
  /** Drops at most `limit` records past their life at `now`. */
  deleteExpired(now: Date, limit: number): Promise<void>;
}

/** The server's URL signing keys. */
export interface SigningKeyRows {
  /** The newest key; `null` before the first. */
  current(): Promise<SigningKey | null>;
  find(id: string): Promise<SigningKey | null>;
  add(key: SigningKey): Promise<void>;
  /** Adds `key` unless one stands, under the rotation's lock, and answers the key that stands: two first signings at once make one key. */
  addFirst(key: SigningKey): Promise<SigningKey>;
  /** A concurrent rotation waits for this transaction to end, so two leave one key. */
  deleteAll(): Promise<void>;
}

/** What the byte sweep keeps between passes. */
export interface ByteSweepRows {
  /** Takes the pass due at `now` and sets the next; `false` when another server took it. */
  claim(now: Date, next: Date): Promise<boolean>;
  /** Marks each of `keys` no row names, forgets the mark of one a row names again, and answers those marked at or before `unnamedBefore`. */
  markUnnamed(
    keys: readonly string[],
    now: Date,
    unnamedBefore: Date,
  ): Promise<readonly string[]>;
  unmark(keys: readonly string[]): Promise<void>;
}

/** The `storage` tables on one transaction. */
export interface StorageTables {
  readonly buckets: BucketRows;
  readonly objects: ObjectRows;
  /** Only the storage login, which owns `storage.objects`, may make or drop one. */
  readonly policies: PolicyRows;
  readonly idempotency: IdempotencyRows;
  readonly sweep: ByteSweepRows;
  readonly signingKeys: SigningKeyRows;
  /** Only the server's own login reaches them. */
  readonly uploadSessions: UploadSessionRows;
  /** Only the server's own login reaches them. */
  readonly resumableUploads: ResumableUploadRows;
}

export type StorageTablesOf = (tx: DatabaseQuery) => StorageTables;
