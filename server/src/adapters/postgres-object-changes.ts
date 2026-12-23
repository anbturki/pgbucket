import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type { ObjectRows } from "../application/storage-tables";
import {
  OBJECT_COLUMNS,
  objectRow,
  objectValuesOf,
} from "./postgres-object-row";
import { likeLiteral, refusalOf } from "./postgres-rows";

type ObjectChanges = Pick<
  ObjectRows,
  "replace" | "move" | "deleteNamed" | "deletePage"
>;

/** An entity tag compares without its quotes: the byte store may keep it quoted (RFC 9110 section 8.8.3). */
const REPLACE_STATEMENT = `update "storage"."objects" set
  "owner_id" = $3, "byte_key" = $4, "size" = $5, "mime_type" = $6,
  "sha256" = $7, "etag" = $8, "cache_control" = $9, "user_metadata" = $10,
  "version" = "version" + 1
where "bucket_id" = $1 and "name" = $2
  and ($11::text[] is null or pg_catalog.btrim("etag", '"') = any($11::text[]))
returning ${OBJECT_COLUMNS}`;

const MOVE_STATEMENT = `update "storage"."objects" set "bucket_id" = $3, "name" = $4
where "bucket_id" = $1 and "name" = $2
returning ${OBJECT_COLUMNS}`;

const DELETE_NAMED_STATEMENT = `delete from "storage"."objects"
where "bucket_id" = $1 and "name" = any($2::text[])
returning ${OBJECT_COLUMNS}`;

/** The names of one page in byte order (`COLLATE "C"`, as the list sorts), read under the caller's row level security. */
const PAGE_NAMES_STATEMENT = `select "name" from "storage"."objects"
where "bucket_id" = $1 and "name" like $2 escape '\\'
  and ($3::text is null or "name" collate "C" > $3::text collate "C")
order by "name" collate "C"
limit $4`;

const nameRow = z.object({ name: z.string() });

function parsedOrNull(rows: readonly unknown[]) {
  const [row] = rows;
  return row === undefined ? null : objectRow.parse(row);
}

/** Each delete drops rows alone, never bytes: a copy may share them, so the byte sweep frees them. */
export function createPostgresObjectChanges(tx: DatabaseQuery): ObjectChanges {
  async function deleteNamed(bucketId: string, names: readonly string[]) {
    if (!names.length) return [];
    const { rows } = await tx
      .query(DELETE_NAMED_STATEMENT, [bucketId, names])
      .catch((error: unknown) => {
        throw refusalOf(error, "conflict");
      });
    return rows.map((row) => objectRow.parse(row));
  }

  return {
    async replace(write, etags) {
      const values = [...objectValuesOf(write), etags];
      const { rows } = await tx
        .query(REPLACE_STATEMENT, values)
        .catch((error: unknown) => {
          throw refusalOf(error, "conflict");
        });
      return parsedOrNull(rows);
    },

    async move(from, to) {
      const values = [from.bucketId, from.name, to.bucketId, to.name];
      const { rows } = await tx
        .query(MOVE_STATEMENT, values)
        .catch((error: unknown) => {
          throw refusalOf(error, "storage_object_already_exists");
        });
      return parsedOrNull(rows);
    },

    deleteNamed,

    async deletePage(bucketId, page) {
      const prefix = `${likeLiteral(page.prefix)}%`;
      const values = [bucketId, prefix, page.after, page.limit + 1];
      const { rows } = await tx.query(PAGE_NAMES_STATEMENT, values);
      const considered = rows.map((row) => nameRow.parse(row).name);
      const deleted = await deleteNamed(
        bucketId,
        considered.slice(0, page.limit),
      );
      return { considered, deleted };
    },
  };
}
