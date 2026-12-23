import type {
  Bucket,
  ObjectListEntry,
  StoredObject,
  StoredPolicy,
} from "../application/storage-tables";
import { STORAGE_LIST_ENTRY_KIND } from "../constants";
import type { JsonValue } from "../errors";

export type JsonObject = { readonly [key: string]: JsonValue };

/** A bucket as the API answers it, by supabase/storage's field names. */
export function bucketView(bucket: Bucket): JsonObject {
  return {
    id: bucket.id,
    name: bucket.name,
    owner_id: bucket.ownerId,
    access_level: bucket.accessLevel,
    file_size_limit: bucket.fileSizeLimit,
    allowed_mime_types: [...bucket.allowedMimeTypes],
    cors_origins: [...bucket.corsOrigins],
    created_at: bucket.createdAt.toISOString(),
    updated_at: bucket.updatedAt.toISOString(),
  };
}

/** An object's facts; never where its bytes are kept. */
export function objectView(object: StoredObject, bucket: Bucket): JsonObject {
  return {
    id: object.id,
    bucket: bucket.name,
    name: object.name,
    owner_id: object.ownerId,
    size: object.size,
    mime_type: object.mimeType,
    etag: object.etag,
    sha256: object.sha256,
    cache_control: object.cacheControl,
    user_metadata: object.userMetadata,
    version: object.version,
    created_at: object.createdAt.toISOString(),
    updated_at: object.updatedAt.toISOString(),
  };
}

/** An access rule: what it allows, to whom, and its condition as the request wrote it. */
export function policyView(policy: StoredPolicy, bucket: Bucket): JsonObject {
  return {
    id: policy.id,
    bucket: bucket.name,
    template: policy.template,
    operation: policy.operation,
    roles: [...policy.roles],
    expression: policy.expression,
  };
}

export function listEntryView(
  entry: ObjectListEntry,
  bucket: Bucket,
): JsonObject {
  if (entry.kind === STORAGE_LIST_ENTRY_KIND.folder) {
    return { kind: entry.kind, name: entry.name };
  }
  return { kind: entry.kind, ...objectView(entry.object, bucket) };
}
