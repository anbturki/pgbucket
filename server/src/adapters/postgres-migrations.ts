import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { DatabasePool, DatabaseQuery } from "../application/database-pool";
import { onlyRow } from "./postgres-rows";

/** Held to the end of the migration's transaction, so servers starting together apply each step once. */
const LOCK = `select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('storage.migrate', 0))`;

const PIN_SEARCH_PATH = "set local search_path to pg_catalog, pg_temp";

const LEDGER = `"storage"."schema_migrations"`;
const SQL_FILE = /^\d{4}-[a-z0-9-]+\.sql$/;

/** What the server reads of its own database once it is migrated. */
export interface Installation {
  /** Made once per database; every byte key starts with it. */
  readonly id: string;
  /** The role the server connected as: the one a secret key's calls run as. */
  readonly login: string;
}

async function appliedNames(tx: DatabaseQuery): Promise<ReadonlySet<string>> {
  const { rows } = await tx.query(`select "name" from ${LEDGER}`, []);
  const parsed = z.array(z.object({ name: z.string() })).parse(rows);
  return new Set(parsed.map(({ name }) => name));
}

async function applyMissing(tx: DatabaseQuery, folder: string): Promise<void> {
  const applied = await appliedNames(tx);
  const names = (await readdir(folder)).filter((name) => SQL_FILE.test(name));
  for (const name of names.sort()) {
    if (applied.has(name)) continue;
    await tx.query(await readFile(join(folder, name), "utf8"), []);
    await tx.query(`insert into ${LEDGER} ("name") values ($1)`, [name]);
  }
}

async function installationOf(tx: DatabaseQuery): Promise<Installation> {
  const text = `select "id", session_user::pg_catalog.text as "login" from "storage"."installation"`;
  const { rows } = await tx.query(text, []);
  return z.object({ id: z.string(), login: z.string() }).parse(onlyRow(rows));
}

/** Applies every step the database lacks, all in one transaction: a step that fails leaves the database as it was. */
export function migrate(
  pool: DatabasePool,
  folder: string,
): Promise<Installation> {
  return pool.transaction(async (tx) => {
    await tx.query(PIN_SEARCH_PATH, []);
    await tx.query(LOCK, []);
    await tx.query(`create schema if not exists "storage"`, []);
    await tx.query(
      `create table if not exists ${LEDGER} (
        "name" pg_catalog.text primary key,
        "applied_at" pg_catalog.timestamptz not null default pg_catalog.now()
      )`,
      [],
    );
    await applyMissing(tx, folder);
    return installationOf(tx);
  });
}
