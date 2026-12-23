import { isFields, isText } from "./guards";
import { isErrorCode, STORAGE_UPSERT_HEADER } from "./protocol";
import type { SignOptions, SignUploadOptions } from "./storage-files";
import { jsonBody, type StorageTransport } from "./storage-transport";
import {
  answerOf,
  type SignedUrl,
  type SignedUrlResult,
  signedUrlOf,
} from "./storage-types";

const SIGNED_URL = "a signed URL";
const TRUE = "true";

function resultOf(value: unknown): SignedUrlResult | null {
  if (!isFields(value) || !isText(value.path)) return null;
  const { path } = value;
  if (isErrorCode(value.error)) {
    return { path, error: value.error };
  }
  const signed = signedUrlOf(value);
  return signed === null ? null : { path, ...signed };
}

function resultsOf(value: unknown): readonly SignedUrlResult[] | null {
  if (!isFields(value) || !Array.isArray(value.data)) return null;
  const results = value.data.map(resultOf);
  return results.every((each) => each !== null) ? results : null;
}

/** Signed URLs of one bucket's files: links that work with no key, for a while. */
export function createSignedUrlCalls(
  transport: StorageTransport,
  bucket: string,
) {
  return {
    /** A download link to a file the caller may read. */
    async createSignedUrl(
      path: string,
      options: SignOptions = {},
    ): Promise<SignedUrl> {
      const answer = await transport.json({
        route: "createSignedUrl",
        params: { bucket, name: path },
        ...jsonBody({ expires_in_seconds: options.expiresIn }),
      });
      return answerOf(answer, signedUrlOf, SIGNED_URL);
    },
    /** Download links in the order asked; a file not there or not readable carries `error` instead. */
    async createSignedUrls(
      paths: readonly string[],
      options: SignOptions = {},
    ): Promise<readonly SignedUrlResult[]> {
      const answer = await transport.json({
        route: "createSignedUrls",
        params: { bucket },
        ...jsonBody({ paths, expires_in_seconds: options.expiresIn }),
      });
      return answerOf(answer, resultsOf, "signed URLs");
    },
    /** A link that uploads one file of this name, send it with `uploadToSignedUrl`. */
    async createSignedUploadUrl(
      path: string,
      options: SignUploadOptions = {},
    ): Promise<SignedUrl> {
      const headers: Record<string, string> = {};
      if (options.upsert === true) headers[STORAGE_UPSERT_HEADER] = TRUE;
      const body = {
        expires_in_seconds: options.expiresIn,
        content_type: options.contentType,
        max_size_bytes: options.maxSizeBytes,
      };
      const answer = await transport.json({
        route: "createSignedUploadUrl",
        params: { bucket, name: path },
        ...jsonBody(body, headers),
      });
      return answerOf(answer, signedUrlOf, SIGNED_URL);
    },
  };
}
