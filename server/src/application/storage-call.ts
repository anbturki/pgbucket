import type { StorageOperation, StorageSettings } from "../constants";
import type { DatabasePool } from "./database-pool";
import type { StoragePrincipal } from "./principal";
import {
  type RequestScope,
  type ScopedTransaction,
  withScope,
} from "./request-scope";

/** One admitted call: who, and through which pool. */
export interface StorageCall {
  readonly pool: DatabasePool;
  readonly settings: StorageSettings;
  /** The database role the server connects as. */
  readonly login: string;
  readonly principal: StoragePrincipal;
  readonly method: string;
  /** The published path the call named. */
  readonly path: string;
  /** The route's pattern: an idempotency key is scoped to it. */
  readonly route: string;
  /** The `Idempotency-Key` header, checked; `null` without one. */
  readonly idempotencyKey: string | null;
  /** The `url` claim of the signed URL the call writes through, which scopes its idempotency key too; `null` otherwise. */
  readonly signedPath: string | null;
}

export function scopeOf(
  call: StorageCall,
  operation: StorageOperation,
): RequestScope {
  return {
    principal: call.principal,
    operation,
    method: call.method,
    path: call.path,
    login: call.login,
  };
}

/** `work` in one transaction under the call's role and claims (`withScope`). */
export function scoped<T>(
  call: StorageCall,
  operation: StorageOperation,
  work: (tx: ScopedTransaction) => Promise<T>,
): Promise<T> {
  return withScope(call.pool, scopeOf(call, operation), work);
}
