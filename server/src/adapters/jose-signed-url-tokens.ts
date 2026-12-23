// The token's claim shapes (`scope`, `url`, `owner`, `upsert`) are ported from supabase/storage
// (src/internal/auth/jwt.ts and src/storage/object.ts, commit be3cecb4), Apache License 2.0;
// changed: see NOTICE.

import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import {
  type SignedUrlClaims,
  type SignedUrlExpectation,
  SignedUrlRefusedError,
  type SignedUrlTokens,
  type SigningKey,
} from "../application/signed-url-tokens";
import { MS_PER_SECOND } from "../application/time";
import { STORAGE_SIGNED_URL_SCOPES } from "../constants";

/** HMAC with SHA-256 (RFC 7518 section 3.2): the key at least the hash's 256 bits. */
const ALGORITHM = "HS256";
const SECRET_BYTES = 32;

const payloadSchema = z.object({
  scope: z.enum(STORAGE_SIGNED_URL_SCOPES),
  bucket_id: z.string(),
  url: z.string(),
  object_id: z.string().nullable(),
  exp: z.number().int(),
  owner: z.string().nullable(),
  upsert: z.boolean(),
  content_type: z.string().nullable(),
  max_size: z.number().int().nullable(),
});

function secondsOf(date: Date): number {
  return Math.floor(date.getTime() / MS_PER_SECOND);
}

function claimsOf(payload: z.infer<typeof payloadSchema>): SignedUrlClaims {
  return {
    scope: payload.scope,
    bucketId: payload.bucket_id,
    url: payload.url,
    objectId: payload.object_id,
    expiresAt: new Date(payload.exp * MS_PER_SECOND),
    owner: payload.owner,
    upsert: payload.upsert,
    contentType: payload.content_type,
    maxSizeBytes: payload.max_size,
  };
}

/** A failed check as its one refusal: expired, or anything else the token got wrong; a failure that is not the token's (the key's read) passes through. */
function refusalOf(error: unknown): unknown {
  if (error instanceof SignedUrlRefusedError) return error;
  if (error instanceof errors.JWTExpired) {
    return new SignedUrlRefusedError("expired");
  }
  if (error instanceof errors.JOSEError) {
    return new SignedUrlRefusedError("invalid");
  }
  return error;
}

async function verified(
  token: string,
  keyOf: (id: string) => Promise<SigningKey | null>,
  expected: SignedUrlExpectation,
): Promise<SignedUrlClaims> {
  const { payload } = await jwtVerify(
    token,
    async ({ kid }) => {
      const key = kid === undefined ? null : await keyOf(kid);
      if (key === null) throw new SignedUrlRefusedError("invalid");
      return key.secret;
    },
    {
      algorithms: [ALGORITHM],
      currentDate: expected.now,
      requiredClaims: ["exp"],
    },
  );
  const parsed = payloadSchema.safeParse(payload);
  const isExpected = parsed.success && parsed.data.scope === expected.scope;
  if (!isExpected) throw new SignedUrlRefusedError("invalid");
  return claimsOf(parsed.data);
}

/** `SignedUrlTokens` on `jose`: an HS256 JWT whose `kid` names the signing key, so a key rotated away, another action, a changed claim or a passed `exp` (no leeway: one server's clock signs and checks) is refused. */
export function createJoseSignedUrlTokens(): SignedUrlTokens {
  return {
    newSecret: () => crypto.getRandomValues(new Uint8Array(SECRET_BYTES)),
    sign(claims, key, now) {
      return new SignJWT({
        scope: claims.scope,
        bucket_id: claims.bucketId,
        url: claims.url,
        object_id: claims.objectId,
        owner: claims.owner,
        upsert: claims.upsert,
        content_type: claims.contentType,
        max_size: claims.maxSizeBytes,
      })
        .setProtectedHeader({ alg: ALGORITHM, kid: key.id })
        .setIssuedAt(secondsOf(now))
        .setExpirationTime(secondsOf(claims.expiresAt))
        .sign(key.secret);
    },
    async verify(token, keyOf, expected) {
      try {
        return await verified(token, keyOf, expected);
      } catch (error) {
        throw refusalOf(error);
      }
    },
  };
}
