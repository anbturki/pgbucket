import {
  STORAGE_CACHE_DIRECTIVE,
  STORAGE_CACHE_DIRECTIVES,
  STORAGE_OBJECT_METADATA_LIMITS,
  type StorageCacheDirective,
  type StorageSettings,
} from "../constants";
import { AppError } from "../errors";

export type ObjectMetadataValue = string | number | boolean | null;

/** A file's custom metadata: a flat JSON object, stored in `user_metadata` and answered as given, never sent back as a header. */
export type ObjectMetadata = Readonly<Record<string, ObjectMetadataValue>>;

type CacheSettings = Pick<StorageSettings, "cacheControlMaxAgeSeconds">;
type MetadataSettings = Pick<
  StorageSettings,
  "userMetadataMaxBytes" | "userMetadataMaxKeys"
>;

const DIRECTIVE_SEPARATOR = ",";
const STORED_SEPARATOR = ", ";
const VALUE_SEPARATOR = "=";
const SECONDS = /^\d{1,10}$/;
const KEY = new RegExp(STORAGE_OBJECT_METADATA_LIMITS.keyPattern);
const SCOPES: readonly StorageCacheDirective[] = [
  STORAGE_CACHE_DIRECTIVE.public,
  STORAGE_CACHE_DIRECTIVE.private,
];

function refuseCacheControl(): never {
  throw new AppError("storage_cache_control_invalid");
}

function isDirective(name: string): name is StorageCacheDirective {
  return STORAGE_CACHE_DIRECTIVES.some((directive) => directive === name);
}

/** One directive in its stored form: a `max-age` in whole seconds within the server's ceiling, any other bare. */
function directiveOf(text: string, settings: CacheSettings): string {
  const [name = "", value, ...rest] = text
    .trim()
    .toLowerCase()
    .split(VALUE_SEPARATOR);
  if (!isDirective(name) || rest.length) refuseCacheControl();
  const isMaxAge = name === STORAGE_CACHE_DIRECTIVE.maxAge;
  if (!isMaxAge) {
    if (value !== undefined) refuseCacheControl();
    return name;
  }
  const isSeconds = value !== undefined && SECONDS.test(value);
  if (!isSeconds || Number(value) > settings.cacheControlMaxAgeSeconds) {
    refuseCacheControl();
  }
  return `${name}${VALUE_SEPARATOR}${Number(value)}`;
}

function isScope(directive: string): boolean {
  return SCOPES.some((scope) => scope === directive);
}

function nameOf(directive: string): string {
  return directive.split(VALUE_SEPARATOR)[0] ?? directive;
}

/**
 * The `Cache-Control` an upload stores on its file (RFC 9111 section 5.2.2),
 * from the closed set `STORAGE_CACHE_DIRECTIVES` alone, each once, never
 * both `public` and `private`; `null` when none was sent.
 */
export function cacheControlOf(
  asked: string | null,
  settings: CacheSettings,
): string | null {
  if (asked === null) return null;
  const tooLong =
    asked.length > STORAGE_OBJECT_METADATA_LIMITS.cacheControlMaxLength;
  if (tooLong) refuseCacheControl();
  const directives = asked
    .split(DIRECTIVE_SEPARATOR)
    .map((text) => directiveOf(text, settings));
  const names = directives.map(nameOf);
  const scopes = names.filter(isScope);
  const isRepeated = new Set(names).size !== names.length;
  if (isRepeated || scopes.length > 1) refuseCacheControl();
  return directives.join(STORED_SEPARATOR);
}

/**
 * The `Cache-Control` a download serves. A file read under its policies is
 * always `private`, whatever the upload stored, so no shared cache keeps a
 * file another caller may not read; with nothing else stored it is
 * `private, no-cache`. On the public path the stored value stands, `public`
 * when it names no scope, and the install's public max-age when none is
 * stored.
 */
export function servedCacheControlOf(
  stored: string | null,
  publicCacheSeconds: number | null,
): string {
  const directives = stored === null ? [] : stored.split(STORED_SEPARATOR);
  const unscoped = directives.filter((directive) => !isScope(directive));
  if (publicCacheSeconds === null) {
    const kept = unscoped.length ? unscoped : [STORAGE_CACHE_DIRECTIVE.noCache];
    return [STORAGE_CACHE_DIRECTIVE.private, ...kept].join(STORED_SEPARATOR);
  }
  if (stored === null) {
    const maxAge = `${STORAGE_CACHE_DIRECTIVE.maxAge}${VALUE_SEPARATOR}${publicCacheSeconds}`;
    return [STORAGE_CACHE_DIRECTIVE.public, maxAge].join(STORED_SEPARATOR);
  }
  if (unscoped.length !== directives.length) return stored;
  return [STORAGE_CACHE_DIRECTIVE.public, ...directives].join(STORED_SEPARATOR);
}

function refuseMetadata(): never {
  throw new AppError("storage_metadata_invalid");
}

function isMetadataValue(value: unknown): value is ObjectMetadataValue {
  if (typeof value === "number") return Number.isFinite(value);
  return (
    value === null || typeof value === "string" || typeof value === "boolean"
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A file's custom metadata as sent (supabase/storage's `user_metadata`):
 * a JSON object of at most `userMetadataMaxKeys` keys, each matching
 * `STORAGE_OBJECT_METADATA_LIMITS.keyPattern` and holding a text, number,
 * boolean or `null`, its JSON at most `userMetadataMaxBytes` in UTF-8;
 * `null` when none was sent.
 */
export function userMetadataOf(
  asked: unknown,
  settings: MetadataSettings,
): ObjectMetadata | null {
  if (asked === null || asked === undefined) return null;
  if (!isPlainObject(asked)) refuseMetadata();
  const entries = Object.entries(asked);
  if (entries.length > settings.userMetadataMaxKeys) refuseMetadata();
  const metadata: Record<string, ObjectMetadataValue> = {};
  for (const [key, value] of entries) {
    if (!KEY.test(key) || !isMetadataValue(value)) refuseMetadata();
    metadata[key] = value;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(metadata)).length;
  if (bytes > settings.userMetadataMaxBytes) refuseMetadata();
  return metadata;
}
