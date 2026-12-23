import type { StorageSettings } from "../constants";
import { AppError, type ErrorCode } from "../errors";
import { parseMediaType } from "./media-types";
import type { SignedUrlClaims, SignedUrlRefusal } from "./signed-url-tokens";
import { MS_PER_SECOND, wholeSecondsOf } from "./time";

const CODE_OF_REFUSAL: Readonly<Record<SignedUrlRefusal, ErrorCode>> = {
  invalid: "storage_signed_url_invalid",
  expired: "storage_signed_url_expired",
};

export function signedUrlRefusal(refusal: SignedUrlRefusal): AppError {
  return new AppError(CODE_OF_REFUSAL[refusal]);
}

/** When a URL signed now expires, in whole seconds as its token holds it: the life asked, else the default; a life past the maximum is refused. */
export function expiryOf(
  settings: StorageSettings,
  askedSeconds: number | null,
  now: Date,
): Date {
  const maxSeconds = settings.signedUrlMaxTtlSeconds;
  const fallback = Math.min(settings.signedUrlDefaultTtlSeconds, maxSeconds);
  const seconds = askedSeconds ?? fallback;
  if (seconds > maxSeconds) {
    throw new AppError("storage_signed_url_expiry_above_settings");
  }
  return wholeSecondsOf(new Date(now.getTime() + seconds * MS_PER_SECOND));
}

/** supabase/storage's `url` claim: the bucket's name and the file's, as the path names them. */
export function signedPathOf(bucketName: string, objectName: string): string {
  return `${bucketName}/${objectName}`;
}

/** The token was signed for this very path; a changed bucket or name is not the same URL. */
export function refuseOtherPath(
  claims: SignedUrlClaims,
  bucketName: string,
  objectName: string,
): void {
  if (claims.url !== signedPathOf(bucketName, objectName)) {
    throw signedUrlRefusal("invalid");
  }
}

/** The media type an upload URL binds, `type/subtype` in lower case; `null` for none named. */
export function boundContentTypeOf(declared: string | null): string | null {
  if (declared === null) return null;
  const type = parseMediaType(declared);
  if (type === null) throw new AppError("storage_mime_type_not_allowed");
  return type;
}

/** An upload through a signed URL carries no more than it allows: its size, then its media type when one was named. */
export function refuseOutsideUploadClaims(
  claims: SignedUrlClaims,
  upload: {
    readonly contentType: string | null;
    readonly sizeBytes: number | null;
  },
): void {
  const { maxSizeBytes, contentType } = claims;
  if (maxSizeBytes !== null && upload.sizeBytes === null) {
    throw new AppError("storage_length_required");
  }
  const isTooLarge =
    maxSizeBytes !== null && (upload.sizeBytes ?? 0) > maxSizeBytes;
  if (isTooLarge) throw new AppError("storage_file_too_large");
  if (contentType === null) return;
  const sent =
    upload.contentType === null ? null : parseMediaType(upload.contentType);
  if (sent !== contentType) throw new AppError("storage_mime_type_not_allowed");
}
