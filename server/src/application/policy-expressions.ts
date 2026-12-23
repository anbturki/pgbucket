import {
  STORAGE_POLICY_LIMITS,
  STORAGE_POLICY_REFUSAL,
  type StoragePolicyRefusal,
} from "../constants";
import { AppError } from "../errors";

/**
 * The words a condition may use, matched without letter case: SQL keywords
 * that read a value (never one that starts a query, such as `select`), the
 * columns of `storage.objects` a rule may read, a few built-in functions,
 * and the types a value may be cast to. Any other name is refused, so a
 * condition reads no other table and calls no other function.
 */
const KEYWORDS = [
  "and",
  "or",
  "not",
  "is",
  "null",
  "true",
  "false",
  "in",
  "like",
  "ilike",
  "between",
  "case",
  "when",
  "then",
  "else",
  "end",
  "any",
  "array",
  "distinct",
  "from",
  "coalesce",
  "nullif",
];
const COLUMNS = [
  "bucket_id",
  "name",
  "owner_id",
  "user_metadata",
  "mime_type",
  "size",
  "created_at",
  "updated_at",
];
const FUNCTIONS = ["now", "lower", "upper", "length", "starts_with"];
const TYPES = [
  "text",
  "uuid",
  "jsonb",
  "int",
  "integer",
  "bigint",
  "numeric",
  "boolean",
  "timestamptz",
  "date",
];
const NAMES: ReadonlySet<string> = new Set([
  ...KEYWORDS,
  ...COLUMNS,
  ...FUNCTIONS,
  ...TYPES,
]);

/** The qualified functions a condition may call, and what each is written as: the `auth.*` names read the call's claims through the storage schema's own helpers. */
const QUALIFIED_NAMES: Readonly<Record<string, string>> = {
  "storage.foldername": "storage.foldername",
  "storage.filename": "storage.filename",
  "storage.extension": "storage.extension",
  "storage.operation": "storage.operation",
  "storage.allow_only_operation": "storage.allow_only_operation",
  "storage.allow_any_operation": "storage.allow_any_operation",
  "auth.uid": "storage.caller_uid",
  "auth.jwt": "storage.caller_jwt",
  "auth.role": "storage.caller_role",
};

const STORAGE_SCHEMA_PREFIX = "storage.";

/** The storage schema's functions a compiled condition may call; the catalogue check after the server compiles a rule admits no other object but the files table. */
export const POLICY_HELPER_FUNCTIONS: readonly string[] = [
  ...new Set(Object.values(QUALIFIED_NAMES)),
].map((name) => name.slice(STORAGE_SCHEMA_PREFIX.length));

const OPERATORS: ReadonlySet<string> = new Set([
  "=",
  "<>",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "||",
  "->",
  "->>",
  "@>",
  "<@",
  "?",
  "?|",
  "?&",
]);

/** Text that never belongs in a condition: a statement end, a comment, a dollar quote or parameter, a quoted name, an escape. */
const FORBIDDEN_TEXT = [";", "--", "/*", "*/", "$", '"', "\\"] as const;

const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]" };
const CLOSERS: ReadonlySet<string> = new Set([")", "]"]);

interface TokenRule {
  readonly pattern: RegExp;
  readonly emit: (text: string) => string;
}

export function refusePolicy(reason: StoragePolicyRefusal): never {
  throw new AppError("storage_policy_invalid", { extensions: { reason } });
}

function nameOf(text: string): string {
  const lowered = text.toLowerCase();
  const qualified = QUALIFIED_NAMES[lowered];
  if (qualified !== undefined) return qualified;
  if (!lowered.includes(".") && NAMES.has(lowered)) return lowered;
  return refusePolicy(STORAGE_POLICY_REFUSAL.nameNotAllowed);
}

function operatorOf(text: string): string {
  if (!OPERATORS.has(text))
    refusePolicy(STORAGE_POLICY_REFUSAL.operatorNotAllowed);
  return text;
}

/**
 * PostgreSQL's lexical rules (PostgreSQL 18 docs, 4.1 "Lexical Structure")
 * for the forms a condition may take: a name, optionally qualified once; a
 * standard string, `''` its only escape; an unsigned number; a run of
 * operator characters taken whole, as the server takes it; `::`; brackets
 * and commas.
 */
const TOKEN_RULES: readonly TokenRule[] = [
  { pattern: /[ \t\n\r]+/y, emit: () => "" },
  {
    pattern:
      /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?(?![A-Za-z0-9_.'])/y,
    emit: nameOf,
  },
  { pattern: /'(?:[^']|'')*'/y, emit: (text) => text },
  { pattern: /[0-9]+(?:\.[0-9]+)?(?![A-Za-z0-9_.])/y, emit: (text) => text },
  { pattern: /::/y, emit: (text) => text },
  { pattern: /[(),[\]]/y, emit: (text) => text },
  { pattern: /[+\-*/<>=~!@#%^&|`?]+/y, emit: operatorOf },
];

function tokenAt(
  expression: string,
  at: number,
): { emitted: string; next: number } {
  for (const rule of TOKEN_RULES) {
    rule.pattern.lastIndex = at;
    const match = rule.pattern.exec(expression);
    if (match === null) continue;
    return { emitted: rule.emit(match[0]), next: rule.pattern.lastIndex };
  }
  return refusePolicy(STORAGE_POLICY_REFUSAL.characterNotAllowed);
}

/** Every bracket closes the one opened last, never below the condition's own level and never deeper than the limit. */
function refuseUnbalanced(tokens: readonly string[]): void {
  const open: string[] = [];
  for (const token of tokens) {
    const closer = OPENERS[token];
    if (closer !== undefined) open.push(closer);
    if (open.length > STORAGE_POLICY_LIMITS.expressionMaxNesting) {
      refusePolicy(STORAGE_POLICY_REFUSAL.unbalanced);
    }
    if (CLOSERS.has(token) && open.pop() !== token) {
      refusePolicy(STORAGE_POLICY_REFUSAL.unbalanced);
    }
  }
  if (open.length) refusePolicy(STORAGE_POLICY_REFUSAL.unbalanced);
}

function refuseForbiddenText(expression: string): void {
  const isTooLong =
    expression.length > STORAGE_POLICY_LIMITS.expressionMaxLength;
  if (isTooLong) refusePolicy(STORAGE_POLICY_REFUSAL.tooLong);
  const hasForbidden = FORBIDDEN_TEXT.some((text) => expression.includes(text));
  if (hasForbidden) refusePolicy(STORAGE_POLICY_REFUSAL.characterNotAllowed);
}

/**
 * A condition as the server will read it, or a refusal naming why: each
 * token checked against the allow lists above and written back alone,
 * separated by one space, so the server parses exactly the tokens judged
 * here; brackets balanced, so the condition cannot close the bucket's own
 * bracket around it. The server then compiles it and the catalogue shows
 * what it reaches (`PolicyRows.create`); a rule passes all three or none.
 */
export function compiledConditionOf(expression: string): string {
  refuseForbiddenText(expression);
  const tokens: string[] = [];
  let at = 0;
  while (at < expression.length) {
    const { emitted, next } = tokenAt(expression, at);
    if (emitted !== "") tokens.push(emitted);
    at = next;
  }
  if (!tokens.length) refusePolicy(STORAGE_POLICY_REFUSAL.notValid);
  refuseUnbalanced(tokens);
  return tokens.join(" ");
}
