import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type { ByteSweepRows } from "../application/storage-tables";

const MARKS = `"storage"."byte_sweep_marks"`;

/** Whether any row names the key: a copied file shares its source's, and an upload under way names its own before the file does. */
const IS_NAMED = `(
  exists (select 1 from "storage"."objects" o where o."byte_key" = k."key")
  or exists (select 1 from "storage"."upload_sessions" s where s."byte_key" = k."key")
  or exists (select 1 from "storage"."resumable_uploads" u where u."byte_key" = k."key")
)`;

const KEYS = `pg_catalog.unnest($1::pg_catalog.text[]) as k("key")`;

const keyRow = z.object({ byte_key: z.string() });

export function createPostgresByteSweep(tx: DatabaseQuery): ByteSweepRows {
  return {
    async claim(now, next) {
      const text = `update "storage"."installation" set "next_sweep_at" = $2
        where "next_sweep_at" <= $1 returning "id"`;
      const { rows } = await tx.query(text, [now, next]);
      return rows.length > 0;
    },
    async markUnnamed(keys, now, unnamedBefore) {
      await tx.query(
        `delete from ${MARKS} m using ${KEYS} where m."byte_key" = k."key" and ${IS_NAMED}`,
        [keys],
      );
      await tx.query(
        `insert into ${MARKS} ("byte_key", "marked_at")
          select k."key", $2 from ${KEYS} where not ${IS_NAMED}
          on conflict ("byte_key") do nothing`,
        [keys, now],
      );
      const { rows } = await tx.query(
        `select "byte_key" from ${MARKS}
          where "byte_key" = any($1::pg_catalog.text[]) and "marked_at" <= $2`,
        [keys, unnamedBefore],
      );
      return rows.map((row) => keyRow.parse(row).byte_key);
    },
    async unmark(keys) {
      await tx.query(
        `delete from ${MARKS} where "byte_key" = any($1::pg_catalog.text[])`,
        [keys],
      );
    },
  };
}
