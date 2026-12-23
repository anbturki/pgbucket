import { isFields } from "./guards";
import type { StorageBucketAccessLevel } from "./protocol";
import { jsonBody, type StorageTransport } from "./storage-transport";
import {
  answerOf,
  bucketOf,
  pageOf,
  type StorageBucket,
  type StoragePage,
} from "./storage-types";

export interface StorageWriteOptions {
  /** Sending the same key again replays the first answer instead of writing twice. */
  readonly idempotencyKey?: string;
}

/** What a bucket's create or update sets; a field left out keeps its value (on create, its default). */
export interface BucketSettings {
  /** `public_read` needs a secret key. Default `private`. */
  readonly accessLevel?: StorageBucketAccessLevel;
  /** `null` clears it back to the server's own limit. */
  readonly fileSizeLimit?: number | null;
  readonly allowedMimeTypes?: readonly string[] | null;
  readonly corsOrigins?: readonly string[] | null;
}

export interface StorageListOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface EmptyBucketOptions {
  /** Only files whose names start with it. */
  readonly prefix?: string;
}

const BUCKET = "a bucket";

function settingsBody(settings: BucketSettings) {
  return {
    access_level: settings.accessLevel,
    file_size_limit: settings.fileSizeLimit,
    allowed_mime_types: settings.allowedMimeTypes,
    cors_origins: settings.corsOrigins,
  };
}

interface EmptiedPage {
  readonly deleted: number;
  readonly nextCursor: string | null;
}

function emptiedPageOf(value: unknown): EmptiedPage | null {
  if (!isFields(value) || typeof value.deleted !== "number") return null;
  const { nextCursor } = value;
  if (nextCursor !== null && typeof nextCursor !== "string") return null;
  return { deleted: value.deleted, nextCursor };
}

function createBucket(transport: StorageTransport) {
  return async (
    name: string,
    settings: BucketSettings = {},
    options: StorageWriteOptions = {},
  ): Promise<StorageBucket> => {
    const answer = await transport.json({
      route: "createBucket",
      ...jsonBody({ name, ...settingsBody(settings) }),
      idempotencyKey: options.idempotencyKey,
    });
    return answerOf(answer, bucketOf, BUCKET);
  };
}

function listBuckets(transport: StorageTransport) {
  return async (
    options: StorageListOptions = {},
  ): Promise<StoragePage<StorageBucket>> => {
    const answer = await transport.json({
      route: "listBuckets",
      query: { limit: options.limit, cursor: options.cursor },
    });
    return answerOf(answer, (value) => pageOf(value, bucketOf), "a page");
  };
}

function getBucket(transport: StorageTransport) {
  return async (name: string): Promise<StorageBucket> => {
    const answer = await transport.json({
      route: "getBucket",
      params: { name },
    });
    return answerOf(answer, bucketOf, BUCKET);
  };
}

function updateBucket(transport: StorageTransport) {
  return async (
    name: string,
    settings: BucketSettings,
    options: StorageWriteOptions = {},
  ): Promise<StorageBucket> => {
    const answer = await transport.json({
      route: "updateBucket",
      params: { name },
      ...jsonBody(settingsBody(settings)),
      idempotencyKey: options.idempotencyKey,
    });
    return answerOf(answer, bucketOf, BUCKET);
  };
}

function deleteBucket(transport: StorageTransport) {
  return (name: string, options: StorageWriteOptions = {}): Promise<void> =>
    transport.empty({
      route: "deleteBucket",
      params: { name },
      idempotencyKey: options.idempotencyKey,
    });
}

function emptyBucket(transport: StorageTransport) {
  const pageAfter = async (
    name: string,
    prefix: string | undefined,
    cursor: string | null,
  ) => {
    const answer = await transport.json({
      route: "emptyBucket",
      params: { name },
      query: { prefix, cursor },
    });
    return answerOf(answer, emptiedPageOf, "a page of deletes");
  };
  return async (
    name: string,
    options: EmptyBucketOptions = {},
  ): Promise<{ readonly deleted: number }> => {
    let deleted = 0;
    let cursor: string | null = null;
    do {
      const page = await pageAfter(name, options.prefix, cursor);
      deleted += page.deleted;
      cursor = page.nextCursor;
    } while (cursor !== null);
    return { deleted };
  };
}

/** The bucket calls of `.storage`. */
export function createBucketCalls(transport: StorageTransport) {
  return {
    createBucket: createBucket(transport),
    listBuckets: listBuckets(transport),
    getBucket: getBucket(transport),
    updateBucket: updateBucket(transport),
    /** Refused `storage_bucket_not_empty` while any file is left: `emptyBucket` first. */
    deleteBucket: deleteBucket(transport),
    /** Deletes every file (under `prefix`, when given) a page at a time; answers how many were deleted. */
    emptyBucket: emptyBucket(transport),
  };
}
