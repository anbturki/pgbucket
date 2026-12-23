// The scope statement is ported from supabase/storage
// (src/internal/database/postgres/scope.ts, commit be3cecb4), Apache License 2.0; changed
// see NOTICE.
import {
  STORAGE_PRINCIPAL_KIND,
  type StorageOperation,
  type StoragePrincipalKind,
} from "../constants";
import { AppError } from "../errors";
import type { DatabasePool, DatabaseQuery } from "./database-pool";
import type { StoragePrincipal } from "./principal";

/**
 * Every GUC a policy may read, set in one statement, each local to the
 * transaction (`set_config(..., true)`, so the connection goes back to the
 * pool clean). The raw token and the request headers Supabase also sets are
 * left out: a policy reads the claims, and a header may carry a secret.
 */
const SCOPE_STATEMENT = `select
  pg_catalog.set_config('role', $1, true),
  pg_catalog.set_config('request.jwt.claim.role', $2, true),
  pg_catalog.set_config('request.jwt.claim.sub', $3, true),
  pg_catalog.set_config('request.jwt.claims', $4, true),
  pg_catalog.set_config('request.method', $5, true),
  pg_catalog.set_config('request.path', $6, true),
  pg_catalog.set_config('storage.operation', $7, true),
  pg_catalog.set_config('storage.allow_delete_query', 'true', true)`;

const SET_ROLE_STATEMENT = "select pg_catalog.set_config('role', $1, true)";

/** PostgreSQL reads `none` as a reset to the session user, which owns the storage tables and so skips their row level security (supabase/storage scope.ts). */
const RESET_ROLE = "none";

/** The Postgres role each caller runs as; `null` for the server's own login. */
const DATABASE_ROLE_OF: Readonly<Record<StoragePrincipalKind, string | null>> =
  {
    [STORAGE_PRINCIPAL_KIND.anon]: "anon",
    [STORAGE_PRINCIPAL_KIND.authenticated]: "authenticated",
    [STORAGE_PRINCIPAL_KIND.service]: null,
  };

/** What one call runs under: who, which operation, and the server's own login. */
export interface RequestScope {
  readonly principal: StoragePrincipal;
  readonly operation: StorageOperation;
  readonly method: string;
  /** The published path the call named. */
  readonly path: string;
  /** The server's login, the session user: the role a secret key runs as. */
  readonly login: string;
}

/** A transaction under the caller's role and claims. */
export interface ScopedTransaction extends DatabaseQuery {
  readonly scope: RequestScope;
  /** Runs `work` as the server's own login, out of row level security, then back as the caller: bucket limits and idempotency records are read whoever calls. */
  asService<T>(work: (tx: DatabaseQuery) => Promise<T>): Promise<T>;
}

function roleOf(scope: RequestScope): string {
  const role = DATABASE_ROLE_OF[scope.principal.kind] ?? scope.login;
  const isUsable = role !== "" && role.toLowerCase() !== RESET_ROLE;
  if (!isUsable) throw new AppError("forbidden");
  return role;
}

/** The claims `request.jwt.claims` holds: the user's, then the call's own, which a token can never replace. */
function claimsOf(principal: StoragePrincipal): Record<string, unknown> {
  const { caller } = principal;
  return {
    ...principal.user?.claims,
    role: principal.kind,
    key_id: caller.keyId,
    key_kind: caller.keyKind,
    request_id: caller.requestId,
    client_address: caller.clientAddress,
  };
}

function scopeValuesOf(scope: RequestScope, role: string): readonly unknown[] {
  return [
    role,
    scope.principal.kind,
    scope.principal.user?.subject ?? "",
    JSON.stringify(claimsOf(scope.principal)),
    scope.method,
    scope.path,
    scope.operation,
  ];
}

/** The one place a call reaches the tables: one transaction whose first statement sets the caller's role and claims, so row level security decides every row `work` touches. The role comes from the key's kind alone, never from the token. */
export function withScope<T>(
  pool: DatabasePool,
  scope: RequestScope,
  work: (tx: ScopedTransaction) => Promise<T>,
): Promise<T> {
  const role = roleOf(scope);
  return pool.transaction(async (tx) => {
    await tx.query(SCOPE_STATEMENT, scopeValuesOf(scope, role));
    return work({
      scope,
      query: (text, values) => tx.query(text, values),
      async asService(serviceWork) {
        await tx.query(SET_ROLE_STATEMENT, [scope.login]);
        const result = await serviceWork(tx);
        await tx.query(SET_ROLE_STATEMENT, [role]);
        return result;
      },
    });
  });
}
