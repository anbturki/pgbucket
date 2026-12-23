import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type {
  ObjectListEntry,
  ObjectListQuery,
  ObjectRows,
  ObjectWrite,
} from "../application/storage-tables";
import { STORAGE_LIST_ENTRY_KIND } from "../constants";
import { createPostgresObjectChanges } from "./postgres-object-changes";
import {
  OBJECT_COLUMNS as COLUMNS,
  objectFields,
  objectRow,
  storedObjectOf,
  objectValuesOf as valuesOf,
  WRITE_COLUMNS,
  WRITE_VALUES,
} from "./postgres-object-row";
import { likeLiteral, onlyRow, refusalOf } from "./postgres-rows";

/** A list row: the entry it falls under, and for an object its whole row; a folder's other fields are `null`. */
const listRow = z.discriminatedUnion("is_folder", [
  z.object({ entry: z.string(), is_folder: z.literal(true) }),
  z.object({ entry: z.string(), is_folder: z.literal(false), ...objectFields }),
]);

function entryOf(row: unknown): ObjectListEntry {
  const parsed = listRow.parse(row);
  if (parsed.is_folder) {
    return { kind: STORAGE_LIST_ENTRY_KIND.folder, name: parsed.entry };
  }
  return {
    kind: STORAGE_LIST_ENTRY_KIND.object,
    name: parsed.entry,
    object: storedObjectOf(parsed),
  };
}

/**
 * Entries under a prefix in name order (byte order, `COLLATE "C"`, so the
 * cursor compares as the sort does): with a delimiter, names sharing the
 * text up to it after the prefix fold into one folder entry, as S3's
 * ListObjectsV2 `CommonPrefixes`. Every row is read under the caller's row
 * level security, so a folder holds only objects the caller may see.
 */
const LIST_STATEMENT = `with matched as (
  select ${COLUMNS}, pg_catalog.substr("name", pg_catalog.char_length($3::text) + 1) as "rest"
  from "storage"."objects"
  where "bucket_id" = $1 and "name" like $2 escape '\\'
    and pg_catalog.substr("name", pg_catalog.char_length($3::text) + 1) ilike $4 escape '\\'
), entries as (
  select *, $5::text is not null and pg_catalog.strpos("rest", $5) > 0 as "is_folder"
  from matched
)
select distinct on ("entry", "is_folder") *
from (
  select case when "is_folder"
    then $6 || pg_catalog.split_part("rest", $5, 1) || $5
    else "name" end collate "C" as "entry", *
  from entries
) as keyed
where $7::text is null or "entry" > $7::text collate "C"
order by "entry", "is_folder", "name" collate "C"
limit $8`;

function listValuesOf(
  bucketId: string,
  query: ObjectListQuery,
): readonly unknown[] {
  return [
    bucketId,
    `${likeLiteral(query.prefix)}%`,
    query.prefix,
    `${likeLiteral(query.search)}%`,
    query.delimiter,
    query.prefix,
    query.after,
    query.limit,
  ];
}

/** Every statement runs under the transaction's role. */
export function createPostgresObjects(tx: DatabaseQuery): ObjectRows {
  async function written(text: string, write: ObjectWrite) {
    const { rows } = await tx
      .query(text, valuesOf(write))
      .catch((error: unknown) => {
        throw refusalOf(error, "storage_object_already_exists");
      });
    return objectRow.parse(onlyRow(rows));
  }

  return {
    async insert(write) {
      const text = `insert into "storage"."objects" ${WRITE_COLUMNS} values ${WRITE_VALUES}`;
      await tx.query(text, valuesOf(write)).catch((error: unknown) => {
        throw refusalOf(error, "storage_object_already_exists");
      });
    },

    upsert: (write) =>
      written(
        `insert into "storage"."objects" ${WRITE_COLUMNS} values ${WRITE_VALUES}
        on conflict ("bucket_id", "name") do update set
          "owner_id" = excluded."owner_id", "byte_key" = excluded."byte_key",
          "size" = excluded."size", "mime_type" = excluded."mime_type",
          "sha256" = excluded."sha256", "etag" = excluded."etag",
          "cache_control" = excluded."cache_control", "user_metadata" = excluded."user_metadata",
          "version" = "objects"."version" + 1
        returning ${COLUMNS}`,
        write,
      ),

    async find(bucketId, name) {
      const text = `select ${COLUMNS} from "storage"."objects" where "bucket_id" = $1 and "name" = $2`;
      const { rows } = await tx.query(text, [bucketId, name]);
      const [row] = rows;
      return row === undefined ? null : objectRow.parse(row);
    },

    async idsByName(bucketId, names) {
      const text = `select "id", "name" from "storage"."objects" where "bucket_id" = $1 and "name" = any($2::text[])`;
      const { rows } = await tx.query(text, [bucketId, names]);
      const found = rows.map((row) =>
        z.object({ id: z.string(), name: z.string() }).parse(row),
      );
      return new Map(found.map((row) => [row.name, row.id]));
    },

    async exists(bucketId) {
      const text = `select exists (select 1 from "storage"."objects" where "bucket_id" = $1) as "found"`;
      const { rows } = await tx.query(text, [bucketId]);
      return z.object({ found: z.boolean() }).parse(onlyRow(rows)).found;
    },

    async list(bucketId, query) {
      const { rows } = await tx.query(
        LIST_STATEMENT,
        listValuesOf(bucketId, query),
      );
      return rows.map(entryOf);
    },

    ...createPostgresObjectChanges(tx),
  };
}
