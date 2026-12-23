import { z } from "zod";
import type { ObjectWrite, StoredObject } from "../application/storage-tables";
import { int8 } from "./postgres-rows";

export const OBJECT_COLUMNS = `"id", "bucket_id", "name", "owner_id", "byte_key", "size", "mime_type",
  "sha256", "etag", "cache_control", "user_metadata", "version", "created_at", "updated_at"`;

const metadataValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A row's custom metadata; a value the server would not have written reads as none. */
export const userMetadataColumn = z
  .record(z.string(), metadataValue)
  .nullable()
  .catch(null);

export const objectFields = {
  id: z.string(),
  bucket_id: z.string(),
  name: z.string(),
  owner_id: z.string().nullable(),
  byte_key: z.string(),
  size: int8,
  mime_type: z.string().nullable(),
  sha256: z.string().nullable(),
  etag: z.string().nullable(),
  cache_control: z.string().nullable(),
  user_metadata: userMetadataColumn,
  version: z.number().int(),
  created_at: z.date(),
  updated_at: z.date(),
};

type ObjectFieldsRow = z.infer<z.ZodObject<typeof objectFields>>;

/** What a row without a stored type is served as (RFC 9110 section 8.3). */
const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

export function storedObjectOf(row: ObjectFieldsRow): StoredObject {
  return {
    id: row.id,
    bucketId: row.bucket_id,
    name: row.name,
    ownerId: row.owner_id,
    byteKey: row.byte_key,
    size: row.size,
    mimeType: row.mime_type ?? UNKNOWN_MEDIA_TYPE,
    sha256: row.sha256,
    etag: row.etag,
    cacheControl: row.cache_control,
    userMetadata: row.user_metadata,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const objectRow = z.object(objectFields).transform(storedObjectOf);

/** The columns an upload or a copy writes, in the order `objectValuesOf` gives them. */
export const WRITE_COLUMNS = `("bucket_id", "name", "owner_id", "byte_key", "size", "mime_type", "sha256", "etag",
  "cache_control", "user_metadata")`;
export const WRITE_VALUES = `($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;

export function objectValuesOf(write: ObjectWrite): readonly unknown[] {
  return [
    write.bucketId,
    write.name,
    write.ownerId,
    write.byteKey,
    write.size,
    write.mimeType,
    write.sha256,
    write.etag,
    write.cacheControl,
    write.userMetadata,
  ];
}
