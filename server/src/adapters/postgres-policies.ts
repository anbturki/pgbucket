import { z } from "zod";
import type { DatabaseQuery } from "../application/database-pool";
import { POLICY_HELPER_FUNCTIONS } from "../application/policy-expressions";
import type {
  PolicyRows,
  PolicyWrite,
  StoredPolicy,
} from "../application/storage-tables";
import {
  STORAGE_POLICY_REFUSAL,
  STORAGE_POLICY_ROLES,
  STORAGE_POLICY_TEMPLATE,
  STORAGE_POLICY_TEMPLATES,
} from "../constants";
import { AppError } from "../errors";
import {
  bucketPrefixOf,
  commentStatement,
  createPolicyStatement,
  dropPolicyStatement,
  OPERATION_OF_COMMAND,
  policyNameOf,
} from "./postgres-policy-sql";
import { int8, likeLiteral, onlyRow } from "./postgres-rows";

/** Every name in the rule resolves in `pg_catalog` alone, and a string is read as written, whatever the database's own settings say. */
const COMPILE_SETTINGS = `select pg_catalog.set_config('search_path', '', true),
  pg_catalog.set_config('standard_conforming_strings', 'on', true)`;

/** As an `oid`: `pg_catalog` has no `oid = regclass`, so one planted in `public` would match better. */
const FILES_TABLE = "'storage.objects'::pg_catalog.regclass::pg_catalog.oid";

const POLICY_OID = `select p.oid from pg_catalog.pg_policy p
  where p.polname = $1 and p.polrelid = ${FILES_TABLE}`;

/**
 * What the server recorded the compiled rule as depending on (PostgreSQL 18
 * docs, 52.18 `pg_depend`; objects made by initdb are pinned and never
 * recorded): anything but the files table, its columns and the storage
 * schema's own helpers counts.
 */
const REACH_OUTSIDE = `select pg_catalog.count(*) as "outside" from pg_catalog.pg_depend d
  where d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass
    and d.objid = (${POLICY_OID})
    and not (
      (d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
        and d.refobjid = 'storage.objects'::pg_catalog.regclass)
      or (d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
        and d.refobjid in (select f.oid from pg_catalog.pg_proc f
          where f.pronamespace = 'storage'::pg_catalog.regnamespace
            and f.proname operator(pg_catalog.=) any ($2::pg_catalog.text[]))))`;

const LIST = `select p.polname as "name", p.polcmd as "command",
    array(select r.rolname::pg_catalog.text from pg_catalog.pg_roles r
      where r.oid operator(pg_catalog.=) any (p.polroles) order by 1) as "roles",
    pg_catalog.obj_description(p.oid, 'pg_policy') as "note"
  from pg_catalog.pg_policy p
  where p.polrelid = ${FILES_TABLE}
    and p.polname like $1 escape '\\'
    and ($2::pg_catalog.text is null or p.polname < $2::pg_catalog.text)
  order by p.polname desc
  limit $3`;

const NAMES = `select p.polname as "name" from pg_catalog.pg_policy p
  where p.polrelid = ${FILES_TABLE} and p.polname like $1 escape '\\'`;

/** SQLSTATE classes the server answers a condition it will not take with: 22 data exception (a literal that is no value of its type), 42 syntax error or access rule violation (PostgreSQL 18 docs, Appendix A). */
const REFUSED_CLASSES = ["22", "42"] as const;
/** SQLSTATE 42710 `duplicate_object`: a rule of the same name, made in the same millisecond. */
const DUPLICATE_OBJECT = "42710";

const sqlState = z.object({ code: z.string() });

const noteSchema = z.object({
  template: z.enum(STORAGE_POLICY_TEMPLATES),
  expression: z.string(),
});

const listRow = z.object({
  name: z.string(),
  command: z.string(),
  roles: z.array(z.enum(STORAGE_POLICY_ROLES)),
  note: z.string().nullable(),
});

function noteOf(note: string | null) {
  const fallback = { template: STORAGE_POLICY_TEMPLATE.custom, expression: "" };
  if (note === null) return fallback;
  try {
    return noteSchema.parse(JSON.parse(note));
  } catch {
    return fallback;
  }
}

function storedOf(row: unknown, prefix: string): StoredPolicy {
  const parsed = listRow.parse(row);
  const operation = OPERATION_OF_COMMAND[parsed.command];
  if (operation === undefined) throw new AppError("internal");
  return {
    id: parsed.name.slice(prefix.length),
    operation,
    roles: parsed.roles,
    ...noteOf(parsed.note),
  };
}

function compileRefusalOf(error: unknown): unknown {
  const parsed = sqlState.safeParse(error);
  if (!parsed.success) return error;
  const { code } = parsed.data;
  if (code === DUPLICATE_OBJECT)
    return new AppError("conflict", { cause: error });
  const isRefused = REFUSED_CLASSES.some((prefix) => code.startsWith(prefix));
  if (!isRefused) return error;
  return new AppError("storage_policy_invalid", {
    cause: error,
    extensions: { reason: STORAGE_POLICY_REFUSAL.notValid },
  });
}

async function refuseReachOutside(tx: DatabaseQuery, write: PolicyWrite) {
  const name = policyNameOf(write.bucketId, write.id);
  const { rows } = await tx.query(REACH_OUTSIDE, [
    name,
    POLICY_HELPER_FUNCTIONS,
  ]);
  const { outside } = z.object({ outside: int8 }).parse(onlyRow(rows));
  if (outside === 0) return;
  throw new AppError("storage_policy_invalid", {
    extensions: { reason: STORAGE_POLICY_REFUSAL.nameNotAllowed },
  });
}

async function namesOf(tx: DatabaseQuery, bucketId: string) {
  const prefix = `${likeLiteral(bucketPrefixOf(bucketId))}%`;
  const { rows } = await tx.query(NAMES, [prefix]);
  return rows.map((row) => z.object({ name: z.string() }).parse(row).name);
}

/** `PolicyRows` as real row level security on `storage.objects`, made and dropped by the login that owns the table: Postgres compiles each rule with an empty search path, the catalogue then shows what it reaches, and anything outside the files table and the schema's own helpers refuses it, the transaction rolled back. */
export function createPostgresPolicies(tx: DatabaseQuery): PolicyRows {
  return {
    async list(bucketId, after, limit) {
      const prefix = bucketPrefixOf(bucketId);
      const afterName = after === null ? null : policyNameOf(bucketId, after);
      const pattern = `${likeLiteral(prefix)}%`;
      const { rows } = await tx.query(LIST, [pattern, afterName, limit]);
      return rows.map((row) => storedOf(row, prefix));
    },

    async create(write) {
      await tx.query(COMPILE_SETTINGS, []);
      await tx
        .query(createPolicyStatement(write), [])
        .catch((error: unknown) => {
          throw compileRefusalOf(error);
        });
      await refuseReachOutside(tx, write);
      await tx.query(commentStatement(write), []);
      const { template, id, operation, roles, expression } = write;
      return { template, id, operation, roles, expression };
    },

    async delete(bucketId, id) {
      const name = policyNameOf(bucketId, id);
      const { rows } = await tx.query(POLICY_OID, [name]);
      if (!rows.length) return false;
      await tx.query(dropPolicyStatement(name), []);
      return true;
    },

    async deleteAll(bucketId) {
      for (const name of await namesOf(tx, bucketId)) {
        await tx.query(dropPolicyStatement(name), []);
      }
    },
  };
}
