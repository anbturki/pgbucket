import type { PolicyWrite } from "../application/storage-tables";
import {
  STORAGE_POLICY_NAME,
  STORAGE_POLICY_OPERATION,
  STORAGE_POLICY_ROLES,
  type StoragePolicyOperation,
} from "../constants";
import { AppError } from "../errors";

export const OBJECTS_TABLE = `"storage"."objects"`;

/** A canonical UUID's text form (RFC 9562 section 4), the only bucket id a rule's text may carry. */
const BUCKET_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RULE_ID = new RegExp(STORAGE_POLICY_NAME.idPattern);
const HYPHEN = /-/g;
const QUOTE = /'/g;

/** Which clause guards which command (PostgreSQL 18 docs, CREATE POLICY): a read and a delete filter the rows there are, an insert checks the new row, an update both. */
const CLAUSES_OF: Readonly<
  Record<StoragePolicyOperation, { using: boolean; check: boolean }>
> = {
  [STORAGE_POLICY_OPERATION.select]: { using: true, check: false },
  [STORAGE_POLICY_OPERATION.insert]: { using: false, check: true },
  [STORAGE_POLICY_OPERATION.update]: { using: true, check: true },
  [STORAGE_POLICY_OPERATION.delete]: { using: true, check: false },
};

/** `polcmd` of `pg_policy` (PostgreSQL 18 docs, 52.38) for each command we make. */
export const OPERATION_OF_COMMAND: Readonly<
  Record<string, StoragePolicyOperation>
> = {
  r: STORAGE_POLICY_OPERATION.select,
  a: STORAGE_POLICY_OPERATION.insert,
  w: STORAGE_POLICY_OPERATION.update,
  d: STORAGE_POLICY_OPERATION.delete,
};

function checked(value: string, pattern: RegExp): string {
  if (!pattern.test(value)) throw new AppError("internal");
  return value;
}

/** Every rule of one bucket starts with this; a list matches it after `likeLiteral`. */
export function bucketPrefixOf(bucketId: string): string {
  const hex = checked(bucketId, BUCKET_ID).replace(HYPHEN, "");
  return `${STORAGE_POLICY_NAME.prefix}${hex}${STORAGE_POLICY_NAME.separator}`;
}

export function policyNameOf(bucketId: string, id: string): string {
  return `${bucketPrefixOf(bucketId)}${checked(id, RULE_ID)}`;
}

export function literalOf(text: string): string {
  return `'${text.replace(QUOTE, "''")}'`;
}

function rolesOf(write: PolicyWrite): string {
  const known: readonly string[] = STORAGE_POLICY_ROLES;
  const isKnown = write.roles.every((role) => known.includes(role));
  if (!isKnown || !write.roles.length) throw new AppError("internal");
  return write.roles.map((role) => `"${role}"`).join(", ");
}

/**
 * The rule's DDL: the bucket's id a literal checked as a UUID, the
 * condition (already reduced to allowed tokens with balanced brackets) in
 * a bracket of its own after it, so it narrows the bucket and never widens
 * past it.
 */
export function createPolicyStatement(write: PolicyWrite): string {
  const bucketId = checked(write.bucketId, BUCKET_ID);
  const scoped = `"bucket_id" = '${bucketId}'::pg_catalog.uuid and (${write.condition})`;
  const clauses = CLAUSES_OF[write.operation];
  const using = clauses.using ? ` using (${scoped})` : "";
  const check = clauses.check ? ` with check (${scoped})` : "";
  const name = policyNameOf(write.bucketId, write.id);
  return `create policy "${name}" on ${OBJECTS_TABLE} as permissive for ${write.operation} to ${rolesOf(write)}${using}${check}`;
}

/** What a list reads back of a rule beside the catalogue: its template and the condition as written. */
export function commentStatement(write: PolicyWrite): string {
  const note = JSON.stringify({
    template: write.template,
    expression: write.expression,
  });
  const name = policyNameOf(write.bucketId, write.id);
  return `comment on policy "${name}" on ${OBJECTS_TABLE} is ${literalOf(note)}`;
}

export function dropPolicyStatement(name: string): string {
  const isOurs = name.startsWith(STORAGE_POLICY_NAME.prefix);
  if (!isOurs || name.includes('"')) throw new AppError("internal");
  return `drop policy if exists "${name}" on ${OBJECTS_TABLE}`;
}
