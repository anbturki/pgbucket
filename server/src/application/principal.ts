import {
  KEY_KIND,
  STORAGE_PRINCIPAL_KIND,
  type StoragePrincipalKind,
} from "../constants";
import type { Caller } from "./caller";

/** An end user's token as verified: its subject and the claims an access rule reads. */
export interface VerifiedUser {
  readonly subject: string;
  readonly claims: Readonly<Record<string, unknown>>;
}

/** Who a call's statements run as, and what `request.jwt.claims` says of it. */
export interface StoragePrincipal {
  readonly kind: StoragePrincipalKind;
  readonly caller: Caller;
  /** `null` with no user token. */
  readonly user: VerifiedUser | null;
}

/** The key decides whether the access rules bind, never the token: a secret key runs as the server's own login, a user token beside it only naming the owner of what it writes. */
export function principalOf(
  caller: Caller,
  user: VerifiedUser | null,
): StoragePrincipal {
  if (caller.keyKind === KEY_KIND.secret) {
    return { kind: STORAGE_PRINCIPAL_KIND.service, caller, user };
  }
  if (user === null) return { kind: STORAGE_PRINCIPAL_KIND.anon, caller, user };
  return { kind: STORAGE_PRINCIPAL_KIND.authenticated, caller, user };
}

/** Who a signed upload writes as: the user it was signed for, under that user's rules, so it never replaces a file only another user may change; with no owner (signed by a key alone), the server's own login. */
export function signedOwnerPrincipalOf(
  caller: Caller,
  owner: string | null,
): StoragePrincipal {
  if (owner === null) {
    return { kind: STORAGE_PRINCIPAL_KIND.service, caller, user: null };
  }
  const user = { subject: owner, claims: { sub: owner } };
  return { kind: STORAGE_PRINCIPAL_KIND.authenticated, caller, user };
}

export function isService(principal: StoragePrincipal): boolean {
  return principal.kind === STORAGE_PRINCIPAL_KIND.service;
}

/** Access rules, public buckets and signing keys: a secret key alone, never a signed upload running as the server. */
export function isAdmin(principal: StoragePrincipal): boolean {
  return isService(principal) && principal.caller.keyKind === KEY_KIND.secret;
}

/** The user an object or bucket a call writes is owned by; `null` for a key alone. */
export function ownerOf(principal: StoragePrincipal): string | null {
  return principal.user?.subject ?? null;
}
