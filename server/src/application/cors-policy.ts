import {
  API_KEY_HEADER,
  CORS_HEADER,
  CORS_PREFLIGHT_MAX_AGE_SECONDS,
  HTTP_METHODS,
  IDEMPOTENCY_KEY_HEADER,
  STORAGE_CONDITION_HEADER,
  STORAGE_OBJECT_HEADER,
  STORAGE_TUS_HEADER,
  STORAGE_UPSERT_HEADER,
} from "../constants";
import type { DatabaseQuery } from "./database-pool";
import type { StorageTablesOf } from "./storage-tables";

/** Every header a browser client of the storage API sets beyond the CORS-safelisted ones (Fetch Standard, "CORS-safelisted request-header"): keys, uploads with their caching and metadata, conditional writes, ranges and TUS. */
const ALLOWED_HEADERS = [
  API_KEY_HEADER,
  "authorization",
  "content-type",
  STORAGE_OBJECT_HEADER.cacheControl,
  STORAGE_OBJECT_HEADER.metadata,
  "range",
  STORAGE_UPSERT_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  STORAGE_CONDITION_HEADER.ifMatch,
  STORAGE_CONDITION_HEADER.ifNoneMatch,
  STORAGE_TUS_HEADER.tusResumable,
  STORAGE_TUS_HEADER.uploadLength,
  STORAGE_TUS_HEADER.uploadMetadata,
  STORAGE_TUS_HEADER.uploadOffset,
];

/** What a script may read of an answer beside the safelisted response headers: a TUS upload's place and offset, a file's tag and range, a refusal's wait, the request id. */
const EXPOSED_HEADERS = [
  "location",
  "etag",
  "content-range",
  "retry-after",
  "x-request-id",
  STORAGE_TUS_HEADER.tusResumable,
  STORAGE_TUS_HEADER.uploadLength,
  STORAGE_TUS_HEADER.uploadOffset,
  STORAGE_TUS_HEADER.uploadExpires,
];

/** The origin echoed, never `*`, and no `Access-Control-Allow-Credentials`: every storage call names its caller by a header, never a cookie. */
function originHeaders(origin: string): Record<string, string> {
  return { [CORS_HEADER.allowOrigin]: origin };
}

/** The answer to an allowed preflight from `origin`. */
export function preflightHeadersOf(origin: string): Record<string, string> {
  return {
    ...originHeaders(origin),
    [CORS_HEADER.allowMethods]: HTTP_METHODS.join(", "),
    [CORS_HEADER.allowHeaders]: ALLOWED_HEADERS.join(", "),
    [CORS_HEADER.maxAge]: String(CORS_PREFLIGHT_MAX_AGE_SECONDS),
    [CORS_HEADER.vary]: "Origin",
  };
}

/** What an answer to an allowed `origin` carries. */
export function actualHeadersOf(origin: string): Record<string, string> {
  return {
    ...originHeaders(origin),
    [CORS_HEADER.exposeHeaders]: EXPOSED_HEADERS.join(", "),
  };
}

/** An origin and the bucket its call's path names, `null` when the bucket is in the body, the upload's metadata or its session. */
export interface CorsTarget {
  readonly bucketName: string | null;
  readonly origin: string;
}

/** An origin is matched exactly as a bucket's `cors_origins` stores it, never `*`; a path naming no bucket takes an origin any bucket lists. */
export function isOriginAllowed(
  tables: StorageTablesOf,
  pool: DatabaseQuery,
  target: CorsTarget,
): Promise<boolean> {
  return tables(pool).buckets.listsOrigin(target.bucketName, target.origin);
}
