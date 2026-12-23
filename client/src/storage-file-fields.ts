import { STORAGE_CACHE_DIRECTIVE, STORAGE_OBJECT_HEADER } from "./protocol";
import type { StorageMetadata } from "./storage-types";

/** What an upload stores on its file beside its bytes and type. */
export interface StorageFileFields {
  /** Whole seconds (`"3600"`, sent as `max-age=3600`), or directives from `max-age=<seconds>`, `no-cache`, `no-store`, `public` and `private`. Default: none, so a download is served as the path decides. */
  readonly cacheControl?: string;
  /** Custom metadata kept with the file and answered by `info` and `list`; never sent back as a header. */
  readonly metadata?: StorageMetadata;
}

const SECONDS = /^\d+$/;

/** The `Cache-Control` to send: whole seconds as `max-age`, anything else as written. */
export function cacheControlOf(given: string | undefined): string | undefined {
  if (given === undefined || !SECONDS.test(given)) return given;
  return `${STORAGE_CACHE_DIRECTIVE.maxAge}=${given}`;
}

/** Base64 (RFC 4648 section 4) of the metadata's UTF-8 JSON. */
function base64Of(metadata: StorageMetadata): string {
  const bytes = new TextEncoder().encode(JSON.stringify(metadata));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The headers a single upload sends for its caching and metadata. */
export function fileHeadersOf(
  fields: StorageFileFields,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const cacheControl = cacheControlOf(fields.cacheControl);
  if (cacheControl !== undefined) {
    headers[STORAGE_OBJECT_HEADER.cacheControl] = cacheControl;
  }
  if (fields.metadata !== undefined) {
    headers[STORAGE_OBJECT_HEADER.metadata] = base64Of(fields.metadata);
  }
  return headers;
}
