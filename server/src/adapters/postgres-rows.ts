import { z } from "zod";
import { AppError, type ErrorCode } from "../errors";

/** SQLSTATE 42501 `insufficient_privilege`: what row level security raises for a row no policy admits (PostgreSQL 18 docs, Appendix A). */
const INSUFFICIENT_PRIVILEGE = "42501";
/** SQLSTATE 23505 `unique_violation`. */
const UNIQUE_VIOLATION = "23505";
/** SQLSTATE 23503 `foreign_key_violation`: a bucket that gained or lost a row while the statement ran. */
const FOREIGN_KEY_VIOLATION = "23503";

const sqlState = z.object({ code: z.string() });

/** A refusal the database answered, as an `AppError` (`taken` for a unique name already held); anything else passes on unchanged. */
export function refusalOf(error: unknown, taken: ErrorCode): unknown {
  const parsed = sqlState.safeParse(error);
  if (!parsed.success) return error;
  const codeOf: Readonly<Record<string, ErrorCode>> = {
    [INSUFFICIENT_PRIVILEGE]: "storage_access_denied",
    [UNIQUE_VIOLATION]: taken,
    [FOREIGN_KEY_VIOLATION]: "conflict",
  };
  const code = codeOf[parsed.data.code];
  return code === undefined ? error : new AppError(code, { cause: error });
}

/** `pg` reads `int8` as text; every size here is far below 2^53. */
export const int8 = z.union([z.string(), z.number()]).transform(Number);

export const countRow = z.object({ count: int8 });

/** Escapes `\`, `%` and `_`, so text matches itself in a `LIKE ... ESCAPE '\'`. */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** The one row a statement must answer; none is a defect, never a refusal. */
export function onlyRow(rows: readonly unknown[]): unknown {
  const [row] = rows;
  if (row === undefined) throw new AppError("internal");
  return row;
}
