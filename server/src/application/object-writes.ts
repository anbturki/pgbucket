import { AppError } from "../errors";
import type { ScopedTransaction } from "./request-scope";
import type {
  ObjectRows,
  ObjectWrite,
  StorageTablesOf,
  StoredObject,
} from "./storage-tables";

/** How a write meets a file of the same name: refused, replaced, refused by `If-None-Match: *`, or replaced only under `If-Match` (RFC 9110 sections 13.1.1 and 13.1.2). */
export const OBJECT_WRITE_MODES = [
  "create",
  "overwrite",
  "absent",
  "match",
] as const;

export type ObjectWriteMode = (typeof OBJECT_WRITE_MODES)[number];

export const OBJECT_WRITE_MODE = {
  create: "create",
  overwrite: "overwrite",
  absent: "absent",
  match: "match",
} as const satisfies { readonly [Mode in ObjectWriteMode]: Mode };

export type ObjectWriteRule =
  | {
      readonly mode: Exclude<ObjectWriteMode, typeof OBJECT_WRITE_MODE.match>;
    }
  | {
      readonly mode: typeof OBJECT_WRITE_MODE.match;
      /** The entity tags `If-Match` names, unquoted; `null` for `*`, any current file. */
      readonly etags: readonly string[] | null;
    };

/** Whether the write may land on a file already there: the operation a policy reads is then an update. */
export function isReplacing(rule: ObjectWriteRule): boolean {
  return (
    rule.mode === OBJECT_WRITE_MODE.overwrite ||
    rule.mode === OBJECT_WRITE_MODE.match
  );
}

function isTaken(error: unknown): boolean {
  return (
    error instanceof AppError && error.code === "storage_object_already_exists"
  );
}

/** A new row is inserted as the caller without `RETURNING` and read back as the server's login, so an upload rule alone admits it; an overwrite reads the row it replaces, so it needs a read rule as well (PostgreSQL 18 docs, CREATE POLICY). */
async function insertNew(
  tables: StorageTablesOf,
  tx: ScopedTransaction,
  write: ObjectWrite,
): Promise<StoredObject> {
  await tables(tx).objects.insert(write);
  const written = await tx.asService((raw) =>
    tables(raw).objects.find(write.bucketId, write.name),
  );
  if (written === null) throw new AppError("internal");
  return written;
}

async function insertAbsent(
  tables: StorageTablesOf,
  tx: ScopedTransaction,
  write: ObjectWrite,
): Promise<StoredObject> {
  try {
    return await insertNew(tables, tx, write);
  } catch (error) {
    if (isTaken(error)) throw new AppError("storage_precondition_failed");
    throw error;
  }
}

async function replaceMatching(
  rows: ObjectRows,
  write: ObjectWrite,
  etags: readonly string[] | null,
): Promise<StoredObject> {
  const replaced = await rows.replace(write, etags);
  if (replaced === null) throw new AppError("storage_precondition_failed");
  return replaced;
}

/** One object row written as `rule` says, under the transaction's role: the one place an upload's or a copy's condition is judged, in the statement that writes. */
export function writeObjectRow(
  tables: StorageTablesOf,
  tx: ScopedTransaction,
  write: ObjectWrite,
  rule: ObjectWriteRule,
): Promise<StoredObject> {
  const rows = tables(tx).objects;
  switch (rule.mode) {
    case OBJECT_WRITE_MODE.create:
      return insertNew(tables, tx, write);
    case OBJECT_WRITE_MODE.overwrite:
      return rows.upsert(write);
    case OBJECT_WRITE_MODE.absent:
      return insertAbsent(tables, tx, write);
    case OBJECT_WRITE_MODE.match:
      return replaceMatching(rows, write, rule.etags);
  }
}

/** A row an earlier write already held has its version moved past the first. */
export function isNewObject(object: StoredObject): boolean {
  return object.version === 1;
}
