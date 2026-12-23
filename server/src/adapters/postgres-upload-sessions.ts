import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type {
  UploadSession,
  UploadSessionRows,
} from "../application/upload-sessions";
import { STORAGE_PRINCIPAL_KINDS } from "../constants";
import { userMetadataColumn } from "./postgres-object-row";
import { countRow, int8, onlyRow } from "./postgres-rows";

const SESSIONS = `"storage"."upload_sessions"`;

const COLUMNS = `s."id", s."bucket_id", b."name" as "bucket_name", s."name",
  s."byte_key", s."multipart_id", s."part_size", s."size_bytes", s."owner_id",
  s."key_id", s."principal_kind", s."mime_type", s."cache_control", s."user_metadata",
  s."upsert", s."expires_at"`;

const FROM = `${SESSIONS} s join "storage"."buckets" b on b."id" = s."bucket_id"`;

const sessionRow = z
  .object({
    id: z.string(),
    bucket_id: z.string(),
    bucket_name: z.string(),
    name: z.string(),
    byte_key: z.string(),
    multipart_id: z.string(),
    part_size: int8,
    size_bytes: int8,
    owner_id: z.string().nullable(),
    key_id: z.string(),
    principal_kind: z.enum(STORAGE_PRINCIPAL_KINDS),
    mime_type: z.string(),
    cache_control: z.string().nullable(),
    user_metadata: userMetadataColumn,
    upsert: z.boolean(),
    expires_at: z.date(),
  })
  .transform(
    (row): UploadSession => ({
      id: row.id,
      bucketId: row.bucket_id,
      bucketName: row.bucket_name,
      name: row.name,
      byteKey: row.byte_key,
      multipartId: row.multipart_id,
      partSizeBytes: row.part_size,
      sizeBytes: row.size_bytes,
      ownerId: row.owner_id,
      keyId: row.key_id,
      principalKind: row.principal_kind,
      mimeType: row.mime_type,
      cacheControl: row.cache_control,
      userMetadata: row.user_metadata,
      upsert: row.upsert,
      expiresAt: row.expires_at,
    }),
  );

/** `UploadSessionRows` on `storage.upload_sessions`, as the storage login, which row level security does not bind. */
export function createPostgresUploadSessions(
  tx: DatabaseQuery,
): UploadSessionRows {
  return {
    async insert(write) {
      const text = `insert into ${SESSIONS} ("bucket_id", "name", "byte_key",
          "multipart_id", "part_size", "size_bytes", "owner_id", "key_id", "principal_kind", "mime_type", "upsert",
          "expires_at", "cache_control", "user_metadata")
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning "id"`;
      const values = [
        write.bucketId,
        write.name,
        write.byteKey,
        write.multipartId,
        write.partSizeBytes,
        write.sizeBytes,
        write.ownerId,
        write.keyId,
        write.principalKind,
        write.mimeType,
        write.upsert,
        write.expiresAt,
        write.cacheControl,
        write.userMetadata,
      ];
      const { rows } = await tx.query(text, values);
      return z.object({ id: z.string() }).parse(onlyRow(rows)).id;
    },

    async find(id, lock) {
      const locking = lock ? `for update of s` : "";
      const text = `select ${COLUMNS} from ${FROM} where s."id" = $1 ${locking}`;
      const { rows } = await tx.query(text, [id]);
      const [row] = rows;
      return row === undefined ? null : sessionRow.parse(row);
    },

    async delete(id) {
      await tx.query(`delete from ${SESSIONS} where "id" = $1`, [id]);
    },

    async takeStale(now, limit) {
      const text = `select ${COLUMNS} from ${FROM}
        where s."expires_at" <= $1
        order by s."expires_at" limit $2 for update of s skip locked`;
      const { rows } = await tx.query(text, [now, limit]);
      return rows.map((row) => sessionRow.parse(row));
    },

    async countStale(now) {
      const text = `select pg_catalog.count(*) as "count" from ${SESSIONS} where "expires_at" <= $1`;
      const { rows } = await tx.query(text, [now]);
      return countRow.parse(onlyRow(rows)).count;
    },

    async deleteStaleOfBucket(bucketId, now) {
      const text = `delete from ${SESSIONS}
        where "bucket_id" = $1 and "expires_at" <= $2`;
      await tx.query(text, [bucketId, now]);
    },
  };
}
