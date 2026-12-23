import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type {
  ResumableUpload,
  ResumableUploadRows,
} from "../application/resumable-rows";
import { STORAGE_PRINCIPAL_KINDS } from "../constants";
import { userMetadataColumn } from "./postgres-object-row";
import { countRow, int8, onlyRow } from "./postgres-rows";

const UPLOADS = `"storage"."resumable_uploads"`;

const COLUMNS = `u."byte_key", u."bucket_id", b."name" as "bucket_name",
  u."name", u."size_bytes", u."mime_type", u."upsert", u."key_id", u."principal_kind",
  u."owner_id", u."expires_at", u."cache_control", u."user_metadata"`;

const FROM = `${UPLOADS} u join "storage"."buckets" b on b."id" = u."bucket_id"`;

const uploadRow = z
  .object({
    byte_key: z.string(),
    bucket_id: z.string(),
    bucket_name: z.string(),
    name: z.string(),
    size_bytes: int8,
    mime_type: z.string(),
    upsert: z.boolean(),
    key_id: z.string(),
    principal_kind: z.enum(STORAGE_PRINCIPAL_KINDS),
    owner_id: z.string().nullable(),
    expires_at: z.date(),
    cache_control: z.string().nullable(),
    user_metadata: userMetadataColumn,
  })
  .transform(
    (row): ResumableUpload => ({
      byteKey: row.byte_key,
      bucketId: row.bucket_id,
      bucketName: row.bucket_name,
      name: row.name,
      sizeBytes: row.size_bytes,
      mimeType: row.mime_type,
      cacheControl: row.cache_control,
      userMetadata: row.user_metadata,
      upsert: row.upsert,
      keyId: row.key_id,
      principalKind: row.principal_kind,
      ownerId: row.owner_id,
      expiresAt: row.expires_at,
    }),
  );

/** `ResumableUploadRows` on `storage.resumable_uploads`, as the storage login, which row level security does not bind. */
export function createPostgresResumableUploads(
  tx: DatabaseQuery,
): ResumableUploadRows {
  return {
    async insert(write) {
      const text = `insert into ${UPLOADS} ("byte_key", "bucket_id", "name",
          "size_bytes", "mime_type", "upsert", "key_id", "principal_kind", "owner_id", "expires_at",
          "cache_control", "user_metadata")
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;
      await tx.query(text, [
        write.byteKey,
        write.bucketId,
        write.name,
        write.sizeBytes,
        write.mimeType,
        write.upsert,
        write.keyId,
        write.principalKind,
        write.ownerId,
        write.expiresAt,
        write.cacheControl,
        write.userMetadata,
      ]);
    },

    async find(byteKey, lock) {
      const locking = lock ? "for update of u" : "";
      const text = `select ${COLUMNS} from ${FROM} where u."byte_key" = $1 ${locking}`;
      const { rows } = await tx.query(text, [byteKey]);
      const [row] = rows;
      return row === undefined ? null : uploadRow.parse(row);
    },

    async delete(byteKey) {
      await tx.query(`delete from ${UPLOADS} where "byte_key" = $1`, [byteKey]);
    },

    async deleteStale(now, limit) {
      const text = `delete from ${UPLOADS} where "id" in (
          select "id" from ${UPLOADS} where "expires_at" <= $1
          order by "expires_at" limit $2 for update skip locked)
        returning "id"`;
      return (await tx.query(text, [now, limit])).rows.length;
    },

    async countStale(now) {
      const text = `select pg_catalog.count(*) as "count" from ${UPLOADS} where "expires_at" <= $1`;
      const { rows } = await tx.query(text, [now]);
      return countRow.parse(onlyRow(rows)).count;
    },

    async deleteStaleOfBucket(bucketId, now) {
      const text = `delete from ${UPLOADS}
        where "bucket_id" = $1 and "expires_at" <= $2`;
      await tx.query(text, [bucketId, now]);
    },
  };
}
