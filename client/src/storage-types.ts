import {
  hasNumbers,
  hasStrings,
  isFields,
  isListOf,
  isOneOf,
  isText,
  isTextOrNull,
} from "./guards";
import type { ErrorCode } from "./protocol";
import {
  HTTP_METHODS,
  type HttpMethod,
  STORAGE_BUCKET_ACCESS_LEVELS,
  STORAGE_LIST_ENTRY_KIND,
  type StorageBucketAccessLevel,
} from "./protocol";

export interface StorageBucket {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly accessLevel: StorageBucketAccessLevel;
  /** The largest file the bucket takes; `null` leaves the server's own limit. */
  readonly fileSizeLimit: number | null;
  /** Media types the bucket takes (`type/subtype` or `type/*`); empty takes any the server allows. */
  readonly allowedMimeTypes: readonly string[];
  readonly corsOrigins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StorageObject {
  readonly id: string;
  readonly bucket: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly size: number;
  readonly mimeType: string;
  readonly etag: string | null;
  /** Lowercase hex SHA-256 of the bytes. */
  readonly sha256: string | null;
  /** The `Cache-Control` the upload stored; `null`: the download path's own. */
  readonly cacheControl: string | null;
  /** The custom metadata the upload stored. */
  readonly metadata: StorageMetadata | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A file's custom metadata: a flat object of text, number, boolean or `null` values. */
export type StorageMetadata = Readonly<
  Record<string, string | number | boolean | null>
>;

export interface StorageFolder {
  readonly kind: typeof STORAGE_LIST_ENTRY_KIND.folder;
  readonly name: string;
}

export type StorageListEntry =
  | StorageFolder
  | ({ readonly kind: typeof STORAGE_LIST_ENTRY_KIND.object } & StorageObject);

export interface StoragePage<T> {
  readonly data: readonly T[];
  /** Send it back as `cursor` for the next page; `null` on the last. */
  readonly nextCursor: string | null;
}

/** A URL the holder sends as given: method, headers and when it stops working. */
export interface SignedUrl {
  readonly url: string;
  readonly method: HttpMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: string;
}

/** One file of a batch: its URL, or the code of why it has none. */
export type SignedUrlResult =
  | ({ readonly path: string } & SignedUrl)
  | { readonly path: string; readonly error: ErrorCode };

interface BucketAnswer {
  readonly id: string;
  readonly name: string;
  readonly owner_id: string | null;
  readonly access_level: StorageBucketAccessLevel;
  readonly file_size_limit: number | null;
  readonly allowed_mime_types: readonly string[];
  readonly cors_origins: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
}

interface ObjectAnswer {
  readonly id: string;
  readonly bucket: string;
  readonly name: string;
  readonly owner_id: string | null;
  readonly size: number;
  readonly mime_type: string;
  readonly etag: string | null;
  readonly sha256: string | null;
  /** Absent from a server older than the file's caching and metadata. */
  readonly cache_control?: unknown;
  readonly user_metadata?: unknown;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SignedUrlAnswer {
  readonly url: string;
  readonly method: HttpMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly expires_at: string;
}

const BUCKET_TEXT = ["id", "name", "created_at", "updated_at"];
const OBJECT_TEXT = [
  "id",
  "bucket",
  "name",
  "mime_type",
  "created_at",
  "updated_at",
];
const OBJECT_NUMBERS = ["size", "version"];

function isTextList(value: unknown): value is readonly string[] {
  return isListOf(value, isText);
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function isBucketAnswer(value: unknown): value is BucketAnswer {
  return (
    isFields(value) &&
    hasStrings(value, BUCKET_TEXT) &&
    isTextOrNull(value.owner_id) &&
    isOneOf(STORAGE_BUCKET_ACCESS_LEVELS, value.access_level) &&
    isNumberOrNull(value.file_size_limit) &&
    isTextList(value.allowed_mime_types) &&
    isTextList(value.cors_origins)
  );
}

function isObjectAnswer(value: unknown): value is ObjectAnswer {
  return (
    isFields(value) &&
    hasStrings(value, OBJECT_TEXT) &&
    hasNumbers(value, OBJECT_NUMBERS) &&
    isTextOrNull(value.owner_id) &&
    isTextOrNull(value.etag) &&
    isTextOrNull(value.sha256)
  );
}

function isHeaders(value: unknown): value is Readonly<Record<string, string>> {
  return isFields(value) && Object.values(value).every(isText);
}

function isSignedUrlAnswer(value: unknown): value is SignedUrlAnswer {
  return (
    isFields(value) &&
    hasStrings(value, ["url", "expires_at"]) &&
    isOneOf(HTTP_METHODS, value.method) &&
    isHeaders(value.headers)
  );
}

/** A bucket as the API answers it; `null` for anything else. */
export function bucketOf(value: unknown): StorageBucket | null {
  if (!isBucketAnswer(value)) return null;
  return {
    id: value.id,
    name: value.name,
    ownerId: value.owner_id,
    accessLevel: value.access_level,
    fileSizeLimit: value.file_size_limit,
    allowedMimeTypes: value.allowed_mime_types,
    corsOrigins: value.cors_origins,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

/** A file's details as the API answers them; `null` for anything else. */
export function objectOf(value: unknown): StorageObject | null {
  if (!isObjectAnswer(value)) return null;
  return {
    id: value.id,
    bucket: value.bucket,
    name: value.name,
    ownerId: value.owner_id,
    size: value.size,
    mimeType: value.mime_type,
    etag: value.etag,
    sha256: value.sha256,
    cacheControl: isText(value.cache_control) ? value.cache_control : null,
    metadata: metadataOf(value.user_metadata),
    version: value.version,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

type MetadataValue = StorageMetadata[string];

function isMetadataValue(value: unknown): value is MetadataValue {
  if (value === null) return true;
  const kind = typeof value;
  return kind === "string" || kind === "number" || kind === "boolean";
}

/** Custom metadata as the API answers it; anything else, or a server that answers none, reads as `null`. */
function metadataOf(value: unknown): StorageMetadata | null {
  if (!isFields(value)) return null;
  const metadata: Record<string, MetadataValue> = {};
  for (const [key, each] of Object.entries(value)) {
    if (!isMetadataValue(each)) return null;
    metadata[key] = each;
  }
  return metadata;
}

export function listEntryOf(value: unknown): StorageListEntry | null {
  if (!isFields(value)) return null;
  const isFolder = value.kind === STORAGE_LIST_ENTRY_KIND.folder;
  if (isFolder && isText(value.name)) {
    return { kind: STORAGE_LIST_ENTRY_KIND.folder, name: value.name };
  }
  const object = objectOf(value);
  if (object === null) return null;
  return { kind: STORAGE_LIST_ENTRY_KIND.object, ...object };
}

/** A signed URL as the API answers it; `null` for anything else. */
export function signedUrlOf(value: unknown): SignedUrl | null {
  if (!isSignedUrlAnswer(value)) return null;
  return {
    url: value.url,
    method: value.method,
    headers: value.headers,
    expiresAt: value.expires_at,
  };
}

/** `{ data, nextCursor }` with each item read by `itemOf`; `null` when any is not one. */
export function pageOf<T>(
  value: unknown,
  itemOf: (item: unknown) => T | null,
): StoragePage<T> | null {
  if (!isFields(value) || !Array.isArray(value.data)) return null;
  if (!isTextOrNull(value.nextCursor)) return null;
  const data: T[] = [];
  for (const raw of value.data) {
    const item = itemOf(raw);
    if (item === null) return null;
    data.push(item);
  }
  return { data, nextCursor: value.nextCursor };
}

/** The answer as `itemOf` reads it, or a `TypeError` naming what it should have been. */
export function answerOf<T>(
  value: unknown,
  itemOf: (item: unknown) => T | null,
  what: string,
): T {
  const item = itemOf(value);
  if (item === null) throw new TypeError(`the answer is not ${what}`);
  return item;
}
