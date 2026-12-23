import { create as contentDispositionOf } from "content-disposition";
import { servedCacheControlOf } from "../application/object-metadata";
import type { RangeAsked } from "../application/object-reads";
import {
  OBJECT_WRITE_MODE,
  type ObjectWriteRule,
} from "../application/object-writes";
import type { StoredObject } from "../application/storage-tables";
import {
  STORAGE_CONDITION_HEADER,
  STORAGE_DOWNLOAD_PARAMETER,
  STORAGE_OBJECT_HEADER,
  STORAGE_UPSERT_HEADER,
} from "../constants";
import { AppError } from "../errors";

const RANGE_UNIT = "bytes=";
const RANGE_PATTERN = /^(\d*)-(\d*)$/;
const DIGITS = /^\d+$/;
const TRUE = "true";
const QUOTE = '"';
const WEAK_PREFIX = "W/";
const NAME_SEPARATOR = "/";

/** Every download carries these: a stored file is whatever its uploader sent, so a page among them must never run as the server's own origin (the W3C CSP Level 3 `sandbox` directive gives it an opaque one) nor be read as another type than the one stored (Fetch standard, `X-Content-Type-Options`). */
const CONTENT_HARDENING = {
  "content-security-policy": "sandbox",
  "x-content-type-options": "nosniff",
} as const;

/**
 * One `Range` (RFC 9110 section 14.1.2) in bytes; `null` for none. A
 * header with several ranges, or one this cannot read, is ignored and the
 * whole file served, as section 14.2 allows.
 */
export function rangeAskedOf(header: string | null): RangeAsked | null {
  if (header === null || !header.startsWith(RANGE_UNIT)) return null;
  const match = RANGE_PATTERN.exec(header.slice(RANGE_UNIT.length).trim());
  if (match === null) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first === "") return { suffix: Number(last) };
  const lastByte = last === "" ? null : Number(last);
  if (lastByte !== null && lastByte < Number(first)) return null;
  return { first: Number(first), last: lastByte };
}

/** `Content-Length` as a whole number of bytes; `null` when it is absent or not one. */
function declaredSizeOf(request: Request): number | null {
  const sent = request.headers.get("content-length");
  if (sent === null || !DIGITS.test(sent)) return null;
  return Number(sent);
}

/** `x-metadata`: base64 (RFC 4648 section 4) of a UTF-8 JSON value, as supabase-js sends it; the use case judges its shape. Never answered back as a header. */
function metadataHeaderOf(request: Request): unknown {
  const sent = request.headers.get(STORAGE_OBJECT_HEADER.metadata);
  if (sent === null) return null;
  try {
    const bytes = Uint8Array.from(atob(sent.trim()), (character) =>
      character.charCodeAt(0),
    );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.parse(text);
  } catch {
    throw new AppError("storage_metadata_invalid");
  }
}

/** What an upload's headers say of the file it writes: its type, caching and custom metadata, and its declared size. */
export function uploadFieldsOf(request: Request) {
  return {
    contentType: request.headers.get("content-type"),
    cacheControl: request.headers.get(STORAGE_OBJECT_HEADER.cacheControl),
    metadata: metadataHeaderOf(request),
    sizeBytes: declaredSizeOf(request),
  };
}

/** `x-upsert: true` (any letter case) replaces; absent or `false` creates; anything else is refused. */
export function upsertAskedOf(request: Request): boolean {
  const sent = request.headers.get(STORAGE_UPSERT_HEADER);
  if (sent === null) return false;
  const value = sent.trim().toLowerCase();
  if (value !== TRUE && value !== "false") throw new AppError("bad_request");
  return value === TRUE;
}

const ANY_TAG = "*";
const TAG_SEPARATOR = ",";

/** `If-Match`'s tags, unquoted, for a strong comparison (RFC 9110 section 13.1.1): a weak tag never matches; `null` for `*`. */
function matchTagsOf(header: string): readonly string[] | null {
  if (header.trim() === ANY_TAG) return null;
  const tags = header.split(TAG_SEPARATOR).map((tag) => tag.trim());
  const strong = tags.filter((tag) => !tag.startsWith(WEAK_PREFIX));
  return strong.map((tag) => tag.replaceAll(QUOTE, ""));
}

/**
 * How a write meets a file of the same name (RFC 9110 sections 13.1.1,
 * 13.1.2 and 13.2.2): `If-Match` replaces only a file whose tag it names,
 * `If-None-Match: *` writes only where no file is (as S3's conditional
 * writes take it, so another value is refused); with both, the one file
 * cannot meet both and the write fails its precondition. Else `x-upsert`.
 */
export function writeRuleOf(
  request: Request,
  upsert: boolean,
): ObjectWriteRule {
  const ifMatch = request.headers.get(STORAGE_CONDITION_HEADER.ifMatch);
  const ifNoneMatch = request.headers.get(STORAGE_CONDITION_HEADER.ifNoneMatch);
  const hasBoth = ifMatch !== null && ifNoneMatch !== null;
  if (hasBoth) throw new AppError("storage_precondition_failed");
  if (ifMatch !== null) {
    return { mode: OBJECT_WRITE_MODE.match, etags: matchTagsOf(ifMatch) };
  }
  if (ifNoneMatch !== null) {
    if (ifNoneMatch.trim() !== ANY_TAG) throw new AppError("bad_request");
    return { mode: OBJECT_WRITE_MODE.absent };
  }
  if (upsert) return { mode: OBJECT_WRITE_MODE.overwrite };
  return { mode: OBJECT_WRITE_MODE.create };
}

function entityTagOf(etag: string): string {
  const isTag = etag.startsWith(QUOTE) || etag.startsWith(WEAK_PREFIX);
  return isTag ? etag : `${QUOTE}${etag}${QUOTE}`;
}

/** `attachment` with the name asked, else the object's own last segment (RFC 6266 through `content-disposition`); `null` without `?download`. */
function dispositionOf(
  object: StoredObject,
  query: URLSearchParams,
): string | null {
  const asked = query.get(STORAGE_DOWNLOAD_PARAMETER);
  if (asked === null) return null;
  const ownName = object.name.split(NAME_SEPARATOR).at(-1) ?? object.name;
  const fileName = asked === "" ? ownName : asked;
  try {
    return contentDispositionOf(fileName);
  } catch {
    throw new AppError("bad_request");
  }
}

export interface ObjectHeaderOptions {
  readonly query: URLSearchParams;
  /** `Cache-Control` max-age of a public bucket's file; `null` for a file read under its policies, kept private. */
  readonly publicCacheSeconds: number | null;
}

/** The headers every answer about one file carries: its type, tag, age, caching and the hardening above. */
export function objectHeadersOf(
  object: StoredObject,
  options: ObjectHeaderOptions,
): Headers {
  const headers = new Headers(CONTENT_HARDENING);
  headers.set("content-type", object.mimeType);
  headers.set("accept-ranges", "bytes");
  headers.set("last-modified", object.updatedAt.toUTCString());
  if (object.etag !== null) headers.set("etag", entityTagOf(object.etag));
  const cacheControl = servedCacheControlOf(
    object.cacheControl,
    options.publicCacheSeconds,
  );
  headers.set(STORAGE_OBJECT_HEADER.cacheControl, cacheControl);
  const disposition = dispositionOf(object, options.query);
  if (disposition !== null) headers.set("content-disposition", disposition);
  return headers;
}
