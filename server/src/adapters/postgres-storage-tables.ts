import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type {
  IdempotencyRecordId,
  IdempotencyRows,
  StorageTables,
} from "../application/storage-tables";
import type { JsonValue } from "../errors";
import { createPostgresBuckets } from "./postgres-buckets";
import { createPostgresByteSweep } from "./postgres-byte-sweep";
import { createPostgresObjects } from "./postgres-objects";
import { createPostgresPolicies } from "./postgres-policies";
import { createPostgresResumableUploads } from "./postgres-resumable-uploads";
import { onlyRow } from "./postgres-rows";
import { createPostgresSigningKeys } from "./postgres-signing-keys";
import { createPostgresUploadSessions } from "./postgres-upload-sessions";

/** Joins a record's parts into one advisory lock name; none of them holds a line break. */
const LOCK_SEPARATOR = "\n";

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);

const recordRow = z.object({
  fingerprint: z.string(),
  status: z.number().int(),
  body: jsonValue,
});

function idValuesOf(id: IdempotencyRecordId): readonly unknown[] {
  return [id.caller, id.method, id.route, id.key];
}

const ID_MATCHES = `"caller" = $1 and "method" = $2 and "route" = $3 and "key" = $4`;

/** No caller role is granted this table. */
function createPostgresIdempotency(tx: DatabaseQuery): IdempotencyRows {
  return {
    async lock(id) {
      const name = idValuesOf(id).join(LOCK_SEPARATOR);
      const text = `select pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) as "locked"`;
      const { rows } = await tx.query(text, [name]);
      return z.object({ locked: z.boolean() }).parse(onlyRow(rows)).locked;
    },

    async find(id, now) {
      const text = `select "fingerprint", "status", "body" from "storage"."idempotency_records"
        where ${ID_MATCHES} and "expires_at" > $5`;
      const { rows } = await tx.query(text, [...idValuesOf(id), now]);
      const [row] = rows;
      return row === undefined ? null : recordRow.parse(row);
    },

    async save(id, record, expiresAt) {
      const text = `insert into "storage"."idempotency_records"
        ("caller", "method", "route", "key", "fingerprint", "status", "body", "expires_at")
        values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        on conflict ("caller", "method", "route", "key") do update set
          "fingerprint" = excluded."fingerprint", "status" = excluded."status",
          "body" = excluded."body", "created_at" = pg_catalog.now(),
          "expires_at" = excluded."expires_at"`;
      const values = [
        ...idValuesOf(id),
        record.fingerprint,
        record.status,
        JSON.stringify(record.body),
        expiresAt,
      ];
      await tx.query(text, values);
    },
    async deleteExpired(now, limit) {
      const text = `delete from "storage"."idempotency_records" where ctid = any(array(
          select ctid from "storage"."idempotency_records" where "expires_at" <= $1
          order by "expires_at" limit $2 for update skip locked))`;
      await tx.query(text, [now, limit]);
    },
  };
}

export function createPostgresStorageTables(tx: DatabaseQuery): StorageTables {
  return {
    buckets: createPostgresBuckets(tx),
    objects: createPostgresObjects(tx),
    policies: createPostgresPolicies(tx),
    idempotency: createPostgresIdempotency(tx),
    sweep: createPostgresByteSweep(tx),
    signingKeys: createPostgresSigningKeys(tx),
    uploadSessions: createPostgresUploadSessions(tx),
    resumableUploads: createPostgresResumableUploads(tx),
  };
}
