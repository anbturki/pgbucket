import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type {
  Bucket,
  BucketFields,
  BucketRows,
} from "../application/storage-tables";
import { STORAGE_BUCKET_ACCESS_LEVELS } from "../constants";
import { int8, onlyRow, refusalOf } from "./postgres-rows";

const COLUMNS = `"id", "name", "owner_id", "access_level", "file_size_limit",
  "allowed_mime_types", "cors_origins", "created_at", "updated_at"`;

const bucketRow = z
  .object({
    id: z.string(),
    name: z.string(),
    owner_id: z.string().nullable(),
    access_level: z.enum(STORAGE_BUCKET_ACCESS_LEVELS),
    file_size_limit: int8.nullable(),
    allowed_mime_types: z.array(z.string()).nullable(),
    cors_origins: z.array(z.string()).nullable(),
    created_at: z.date(),
    updated_at: z.date(),
  })
  .transform(
    (row): Bucket => ({
      id: row.id,
      name: row.name,
      ownerId: row.owner_id,
      accessLevel: row.access_level,
      fileSizeLimit: row.file_size_limit,
      allowedMimeTypes: row.allowed_mime_types ?? [],
      corsOrigins: row.cors_origins ?? [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }),
  );

/** Each field's column; an update sets only the fields it names. */
const COLUMN_OF: Readonly<Record<keyof BucketFields, string>> = {
  accessLevel: "access_level",
  fileSizeLimit: "file_size_limit",
  allowedMimeTypes: "allowed_mime_types",
  corsOrigins: "cors_origins",
};

const FIELDS = [
  "accessLevel",
  "fileSizeLimit",
  "allowedMimeTypes",
  "corsOrigins",
] as const satisfies readonly (keyof BucketFields)[];

function bucketsOf(rows: readonly unknown[]): readonly Bucket[] {
  return rows.map((row) => bucketRow.parse(row));
}

function updateOf(name: string, fields: Partial<BucketFields>) {
  const named = FIELDS.filter((field) => fields[field] !== undefined);
  const sets = named.map((field, at) => `"${COLUMN_OF[field]}" = $${at + 2}`);
  if (!sets.length) {
    return {
      text: `select ${COLUMNS} from "storage"."buckets" where "name" = $1`,
      values: [name],
    };
  }
  const text = `update "storage"."buckets" set ${sets.join(", ")}
    where "name" = $1 returning ${COLUMNS}`;
  return { text, values: [name, ...named.map((field) => fields[field])] };
}

/** Every statement runs under the transaction's role. */
export function createPostgresBuckets(tx: DatabaseQuery): BucketRows {
  return {
    async create(name, fields, ownerId) {
      const text = `insert into "storage"."buckets"
        ("name", "owner_id", "access_level", "file_size_limit", "allowed_mime_types", "cors_origins")
        values ($1, $2, $3, $4, $5, $6) returning ${COLUMNS}`;
      const values = [
        name,
        ownerId,
        fields.accessLevel,
        fields.fileSizeLimit,
        fields.allowedMimeTypes,
        fields.corsOrigins,
      ];
      const { rows } = await tx.query(text, values).catch((error: unknown) => {
        throw refusalOf(error, "storage_bucket_already_exists");
      });
      return bucketRow.parse(onlyRow(rows));
    },

    async list(after, limit) {
      const text = `select ${COLUMNS} from "storage"."buckets"
        where $1::uuid is null or "id" < $1::uuid order by "id" desc limit $2`;
      const { rows } = await tx.query(text, [after, limit]);
      return bucketsOf(rows);
    },

    async find(name) {
      const text = `select ${COLUMNS} from "storage"."buckets" where "name" = $1`;
      const { rows } = await tx.query(text, [name]);
      return bucketsOf(rows)[0] ?? null;
    },

    async update(name, fields) {
      const { text, values } = updateOf(name, fields);
      const { rows } = await tx.query(text, values).catch((error: unknown) => {
        throw refusalOf(error, "storage_bucket_already_exists");
      });
      return bucketsOf(rows)[0] ?? null;
    },

    async delete(name) {
      const text = `delete from "storage"."buckets" where "name" = $1 returning "id"`;
      const { rows } = await tx.query(text, [name]).catch((error: unknown) => {
        throw refusalOf(error, "storage_bucket_not_empty");
      });
      return Boolean(rows.length);
    },

    async listsOrigin(name, origin) {
      const text = `select 1 from "storage"."buckets"
        where ($1::text is null or "name" = $1) and $2 = any("cors_origins") limit 1`;
      const { rows } = await tx.query(text, [name, origin]);
      return Boolean(rows.length);
    },
  };
}
