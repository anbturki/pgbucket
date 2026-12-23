import type { SignedTarget } from "../application/signed-url-uses";
import type { SignedName, SignedToken } from "../application/signed-urls";
import {
  HTTP_METHOD,
  STORAGE_PATH_PREFIX,
  STORAGE_SIGNED_URL_TOKEN_PARAMETER,
} from "../constants";
import type { ErrorCode } from "../errors";
import type { JsonObject } from "./storage-views";

/** A batch name with no URL: not there, or not the caller's to read, never told apart (a single sign answers the same 404). */
const UNSIGNED_CODE: ErrorCode = "storage_object_not_found";
const SEPARATOR = "/";
const BUCKET_PART = ":bucket";
const NAME_PART = "*name";

function encodedName(name: string): string {
  return name.split(SEPARATOR).map(encodeURIComponent).join(SEPARATOR);
}

/** The URL at the server's public origin, its token in the query: `pattern` with the bucket and the file filled in. */
export function signedUrlOf(
  origin: string,
  pattern: string,
  target: SignedTarget,
  signed: Pick<SignedToken, "token">,
): string {
  const path = pattern
    .replace(BUCKET_PART, encodeURIComponent(target.bucketName))
    .replace(NAME_PART, encodedName(target.objectName));
  const url = new URL(`${STORAGE_PATH_PREFIX}${path}`, origin);
  url.searchParams.set(STORAGE_SIGNED_URL_TOKEN_PARAMETER, signed.token);
  return url.href;
}

/** Where to send the request, how, which headers to send, and until when. */
function presignView(
  url: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  signed: SignedToken,
): JsonObject {
  return {
    url,
    method,
    headers: { ...headers },
    expires_at: signed.expiresAt.toISOString(),
  };
}

export function signedDownloadView(
  url: string,
  signed: SignedToken,
): JsonObject {
  return presignView(url, HTTP_METHOD.get, {}, signed);
}

/** An upload URL names the media type it binds, so the client sends that very one. */
export function signedUploadView(
  url: string,
  signed: SignedToken,
  contentType: string | null,
): JsonObject {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers["content-type"] = contentType;
  return presignView(url, HTTP_METHOD.put, headers, signed);
}

/** A batch in the order asked: each name's URL, or the code of why it has none. */
export function batchView(
  bucketName: string,
  names: readonly SignedName[],
  urlOf: (target: SignedTarget, signed: SignedToken) => string,
): JsonObject {
  const data = names.map(({ name, signed }): JsonObject => {
    if (signed === null) return { path: name, error: UNSIGNED_CODE };
    const url = urlOf({ bucketName, objectName: name }, signed);
    return { path: name, ...signedDownloadView(url, signed) };
  });
  return { data };
}
