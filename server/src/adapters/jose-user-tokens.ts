import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  errors,
  type JWTPayload,
  type JWTVerifyOptions,
  jwtVerify,
} from "jose";
import type { VerifiedUser } from "../application/principal";
import { MS_PER_SECOND } from "../application/time";
import {
  UserTokenRefusedError,
  type UserTokens,
} from "../application/user-tokens";
import { isLoopbackHost, STORAGE_POLICY_CLAIMS } from "../constants";
import { AppError } from "../errors";

export type UserTokenKeySource =
  | { readonly secret: string }
  | { readonly jwksUrl: string };

export interface JoseUserTokensConfig {
  readonly keys: UserTokenKeySource;
  /** `null`: any issuer the key signs for. */
  readonly issuer: string | null;
  /** `null`: any audience. */
  readonly audience: string | null;
  readonly leewaySeconds: number;
  readonly jwksCacheSeconds: number;
  /** Hosts a key set may be read from over plain HTTP besides loopback. */
  readonly plaintextHosts: readonly string[];
}

/** Bounds the work an unverified token can cause before any decoding. */
const MAX_TOKEN_LENGTH = 8192;

/** RFC 7518 section 3.2: an HS256 key holds at least as many bits as its hash. */
const MIN_SECRET_BYTES = 32;

const SHARED_SECRET_ALGORITHMS = ["HS256"];
/** Asymmetric only: a public key from the set must never pass as an HMAC secret (RFC 8725 section 3.1). */
const KEY_SET_ALGORITHMS = [
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
  "PS256",
  "PS384",
  "PS512",
  "RS256",
  "RS384",
  "RS512",
];

/** jose's codes for a key set it could not read: an outage, never the caller's token. */
const UNAVAILABLE_CODES = new Set<string>([
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
  "ERR_JWK_INVALID",
  "ERR_JOSE_GENERIC",
]);

const HTTPS_PROTOCOL = "https:";
const HTTP_PROTOCOL = "http:";

function isRefusal(error: unknown): error is errors.JOSEError {
  return (
    error instanceof errors.JOSEError && !UNAVAILABLE_CODES.has(error.code)
  );
}

/** A machine client's own token (RFC 9068 section 2.2): no person, so never `authenticated`. */
function isClientToken(payload: JWTPayload): boolean {
  const clientId = payload.client_id;
  const isClient = typeof clientId === "string" && clientId === payload.sub;
  return isClient && payload.session_id === undefined;
}

function userOf(payload: JWTPayload): VerifiedUser {
  const { sub } = payload;
  if (typeof sub !== "string" || sub === "" || isClientToken(payload)) {
    throw new UserTokenRefusedError("claims_invalid");
  }
  const claims: Record<string, unknown> = {};
  for (const name of STORAGE_POLICY_CLAIMS) {
    if (payload[name] !== undefined) claims[name] = payload[name];
  }
  return { subject: sub, claims };
}

/** The header read unverified only to refuse it early: no extension it asks us to understand (RFC 7515 section 4.1.11, RFC 7797). */
function refuseHeaderOf(token: string): void {
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new UserTokenRefusedError("malformed");
  }
  try {
    const header = decodeProtectedHeader(token);
    if (header.crit === undefined && header.b64 === undefined) return;
  } catch {
    throw new UserTokenRefusedError("malformed");
  }
  throw new UserTokenRefusedError("malformed");
}

function keySetUrlOf(text: string, plaintextHosts: readonly string[]): URL {
  const url = new URL(text);
  const isAllowedPlaintext =
    url.protocol === HTTP_PROTOCOL &&
    (isLoopbackHost(url.hostname) || plaintextHosts.includes(url.hostname));
  if (url.protocol !== HTTPS_PROTOCOL && !isAllowedPlaintext) {
    throw new Error(
      "the key set URL must be https, or http on a loopback or listed plaintext host",
    );
  }
  return url;
}

function secretBytesOf(secret: string): Uint8Array {
  const bytes = new TextEncoder().encode(secret);
  if (bytes.byteLength < MIN_SECRET_BYTES) {
    throw new Error(
      `the JWT secret must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  return bytes;
}

type Verify = (
  token: string,
  options: JWTVerifyOptions,
) => Promise<{ readonly payload: JWTPayload }>;

function verifierOf(config: JoseUserTokensConfig): Verify {
  if ("secret" in config.keys) {
    const secret = secretBytesOf(config.keys.secret);
    return (token, options) =>
      jwtVerify(token, secret, {
        ...options,
        algorithms: SHARED_SECRET_ALGORITHMS,
      });
  }
  const url = keySetUrlOf(config.keys.jwksUrl, config.plaintextHosts);
  const keySet = createRemoteJWKSet(url, {
    cacheMaxAge: config.jwksCacheSeconds * MS_PER_SECOND,
  });
  return (token, options) =>
    jwtVerify(token, keySet, { ...options, algorithms: KEY_SET_ALGORITHMS });
}

/** `UserTokens` on `jose`: a pinned algorithm, `exp` and `sub` required, the issuer and audience checked when configured. */
export function createJoseUserTokens(config: JoseUserTokensConfig): UserTokens {
  const verify = verifierOf(config);
  return {
    async verify(token, now) {
      refuseHeaderOf(token);
      try {
        const { payload } = await verify(token, {
          issuer: config.issuer ?? undefined,
          audience: config.audience ?? undefined,
          clockTolerance: config.leewaySeconds,
          currentDate: now,
          requiredClaims: ["sub", "exp"],
        });
        return userOf(payload);
      } catch (error) {
        if (error instanceof UserTokenRefusedError) throw error;
        if (isRefusal(error)) throw new UserTokenRefusedError(error.code);
        throw new AppError("unavailable", { cause: error });
      }
    },
  };
}
