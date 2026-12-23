import { AppError } from "../errors";
import type { VerifiedUser } from "./principal";

/** Why a token was refused: logged, never sent. */
export class UserTokenRefusedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`user token refused: ${reason}`);
    this.name = "UserTokenRefusedError";
    this.reason = reason;
  }
}

/** Verifies an end user's token. A bad token throws `UserTokenRefusedError`; a key set that cannot be read `AppError("unavailable")`. */
export interface UserTokens {
  verify(token: string, now: Date): Promise<VerifiedUser>;
}

const BEARER = "bearer";
const SCHEME_SEPARATOR = " ";

export function userTokenRefusal(): AppError {
  return new AppError("user_token_invalid");
}

/** The bearer token in `Authorization` (RFC 6750 section 2.1), `null` without the header; any other scheme is refused. */
export function bearerTokenOf(authorization: string | null): string | null {
  if (authorization === null) return null;
  const trimmed = authorization.trim();
  const at = trimmed.indexOf(SCHEME_SEPARATOR);
  const scheme = at < 0 ? trimmed : trimmed.slice(0, at);
  const token = at < 0 ? "" : trimmed.slice(at + 1).trim();
  const isBearer = scheme.toLowerCase() === BEARER && token !== "";
  if (!isBearer) throw userTokenRefusal();
  return token;
}
