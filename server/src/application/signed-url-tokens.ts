import type { StorageSignedUrlScope } from "../constants";

/** A URL signing key: its id names it in every token it signs. */
export interface SigningKey {
  readonly id: string;
  readonly secret: Uint8Array;
}

/** What a signed URL binds: the bucket by id and name, the file, the action, and for an upload who owns the file and what it may be. */
export interface SignedUrlClaims {
  readonly scope: StorageSignedUrlScope;
  readonly bucketId: string;
  /** `<bucket name>/<object name>`, supabase/storage's `url` claim. */
  readonly url: string;
  /** The row a download serves, so a file deleted and put again under the name is not it; `null` for an upload. */
  readonly objectId: string | null;
  readonly expiresAt: Date;
  /** The end user an upload's file is owned by; `null` for a key alone or a download. */
  readonly owner: string | null;
  /** Whether an upload replaces a file of the same name (`x-upsert` when signed). */
  readonly upsert: boolean;
  /** The media type an upload must carry; `null` for any the bucket takes. */
  readonly contentType: string | null;
  /** The most bytes an upload may carry; `null` for the bucket's own limit. */
  readonly maxSizeBytes: number | null;
}

/** Why a token was refused: never told apart to the caller beyond expired or not. */
export const SIGNED_URL_REFUSALS = ["invalid", "expired"] as const;

export type SignedUrlRefusal = (typeof SIGNED_URL_REFUSALS)[number];

export class SignedUrlRefusedError extends Error {
  readonly refusal: SignedUrlRefusal;

  constructor(refusal: SignedUrlRefusal) {
    super(`signed URL refused: ${refusal}`);
    this.name = "SignedUrlRefusedError";
    this.refusal = refusal;
  }
}

/** The check a verified token must also pass: the action asked. */
export interface SignedUrlExpectation {
  readonly scope: StorageSignedUrlScope;
  readonly now: Date;
}

/** Signs and checks signed-URL tokens; refuses with `SignedUrlRefusedError` alone. */
export interface SignedUrlTokens {
  newSecret(): Uint8Array;
  sign(claims: SignedUrlClaims, key: SigningKey, now: Date): Promise<string>;
  /** `keyOf` answers the key by the id the token names, `null` for none. */
  verify(
    token: string,
    keyOf: (id: string) => Promise<SigningKey | null>,
    expected: SignedUrlExpectation,
  ): Promise<SignedUrlClaims>;
}
