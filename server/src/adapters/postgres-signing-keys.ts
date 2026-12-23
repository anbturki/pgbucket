import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import type { SigningKey } from "../application/signed-url-tokens";
import type { SigningKeyRows } from "../application/storage-tables";

/** Held to the rotation's commit, so a second rotation waits, then its delete (a new statement, a new snapshot under READ COMMITTED) sees the first one's key and removes it: one key is left (PostgreSQL 18 docs, 9.28.10, 13.3.5 and 13.2.1). */
const ROTATION_LOCK =
  "select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))";
const ROTATION_LOCK_NAME = "storage.signing_keys.rotate";

const CURRENT_STATEMENT = `select "id", "secret" from "storage"."signing_keys" order by "created_at" desc, "id" limit 1`;

/** Runs after the rotation's lock, a new statement under READ COMMITTED: it sees a key another first signing committed while this one waited, and adds none. */
const ADD_FIRST_STATEMENT = `insert into "storage"."signing_keys" ("id", "secret")
  select $1, $2 where not exists (select 1 from "storage"."signing_keys")`;

const keyRow = z.object({ id: z.string(), secret: z.instanceof(Uint8Array) });

function keyOf(rows: readonly unknown[]): SigningKey | null {
  const [row] = rows;
  if (row === undefined) return null;
  const parsed = keyRow.parse(row);
  return { id: parsed.id, secret: new Uint8Array(parsed.secret) };
}

/** No caller role is granted this table. */
export function createPostgresSigningKeys(tx: DatabaseQuery): SigningKeyRows {
  async function current() {
    return keyOf((await tx.query(CURRENT_STATEMENT, [])).rows);
  }

  return {
    current,

    async find(id) {
      const text = `select "id", "secret" from "storage"."signing_keys"
        where "id" = $1`;
      return keyOf((await tx.query(text, [id])).rows);
    },

    async add(key) {
      const text = `insert into "storage"."signing_keys" ("id", "secret") values ($1, $2)`;
      await tx.query(text, [key.id, Buffer.from(key.secret)]);
    },

    async addFirst(key) {
      await tx.query(ROTATION_LOCK, [ROTATION_LOCK_NAME]);
      const values = [key.id, Buffer.from(key.secret)];
      await tx.query(ADD_FIRST_STATEMENT, values);
      const standing = await current();
      if (standing === null) throw new Error("no signing key after adding one");
      return standing;
    },

    async deleteAll() {
      await tx.query(ROTATION_LOCK, [ROTATION_LOCK_NAME]);
      await tx.query(`delete from "storage"."signing_keys"`, []);
    },
  };
}
