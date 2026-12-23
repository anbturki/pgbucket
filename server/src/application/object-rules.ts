import { STORAGE_API_LIMITS, type StorageSettings } from "../constants";
import { AppError } from "../errors";
import {
  isAdmitted,
  type MediaTypeCatalogue,
  parseMediaType,
} from "./media-types";
import type { Bucket, StoredObject } from "./storage-tables";

const SEGMENT_SEPARATOR = "/";
const DOT_SEGMENTS = new Set(["", ".", ".."]);
/** The C0 controls end below it; DEL is the one other control in ASCII. */
const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;
/** What a body is when neither the request nor the name says (RFC 9110 section 8.3). */
const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

const encoder = new TextEncoder();

/** C0 controls and DEL: never part of a name a URL or a header carries back. */
function hasControlCharacter(name: string): boolean {
  return [...name].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < FIRST_PRINTABLE || code === DELETE;
  });
}

/** An object name: at most S3's 1,024 bytes, no control character, and segments that are neither empty nor `.` or `..`, so a name reads one way as a path. */
export function refuseInvalidObjectName(name: string): void {
  const isTooLong =
    encoder.encode(name).byteLength > STORAGE_API_LIMITS.objectNameMaxBytes;
  const segments = name.split(SEGMENT_SEPARATOR);
  const hasDotSegment = segments.some((segment) => DOT_SEGMENTS.has(segment));
  const isInvalid = isTooLong || hasDotSegment || hasControlCharacter(name);
  if (isInvalid) throw new AppError("storage_name_invalid");
}

/** The largest upload a bucket takes: its own limit within the server's. */
export function maxUploadBytesOf(
  settings: StorageSettings,
  bucket: Bucket,
): number {
  const own = bucket.fileSizeLimit ?? settings.maxFileSizeBytes;
  return Math.min(own, settings.maxFileSizeBytes);
}

/** The declared size, refused before any byte is read when missing or over the limit. */
export function refuseSize(sizeBytes: number | null, maxBytes: number): number {
  if (sizeBytes === null) throw new AppError("storage_length_required");
  if (sizeBytes > maxBytes) throw new AppError("storage_file_too_large");
  return sizeBytes;
}

export interface MediaTypeRules {
  readonly settings: StorageSettings;
  readonly bucket: Bucket;
  readonly catalogue: MediaTypeCatalogue;
}

/** The type an upload is kept as: the request's own with its parameters, else the one its name's extension names, else `application/octet-stream`; refused unless both the server's and the bucket's allowed types admit it. */
export function mediaTypeOfUpload(
  declared: string | null,
  name: string,
  rules: MediaTypeRules,
): string {
  const named = rules.catalogue.typeOfName(name) ?? UNKNOWN_MEDIA_TYPE;
  const type = declared === null ? named : parseMediaType(declared);
  if (type === null) throw new AppError("storage_mime_type_not_allowed");
  const isAllowed =
    isAdmitted(type, rules.settings.allowedMimeTypes) &&
    isAdmitted(type, rules.bucket.allowedMimeTypes);
  if (!isAllowed) throw new AppError("storage_mime_type_not_allowed");
  return declared === null ? type : declared.trim();
}

/** A file moved or copied into a bucket meets that bucket's limits, as an upload there would. */
export function refuseIntoBucket(
  object: StoredObject,
  rules: MediaTypeRules,
): void {
  refuseSize(object.size, maxUploadBytesOf(rules.settings, rules.bucket));
  mediaTypeOfUpload(object.mimeType, object.name, rules);
}
