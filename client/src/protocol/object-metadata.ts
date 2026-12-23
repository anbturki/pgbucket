/**
 * The `Cache-Control` directives an upload may store on its file (RFC 9111
 * section 5.2.2): how long a cache may keep it, whether it must check first
 * or keep nothing, and whether a shared cache may hold it. Any other
 * directive is refused, so a stored value is always one the download path
 * can serve safely.
 */
export const STORAGE_CACHE_DIRECTIVES = [
  "max-age",
  "no-cache",
  "no-store",
  "public",
  "private",
] as const;

export type StorageCacheDirective = (typeof STORAGE_CACHE_DIRECTIVES)[number];

export const STORAGE_CACHE_DIRECTIVE = {
  maxAge: "max-age",
  noCache: "no-cache",
  noStore: "no-store",
  public: "public",
  private: "private",
} as const satisfies {
  readonly [Key: string]: StorageCacheDirective;
};

/** The request headers an upload reads its file's caching and custom metadata from: the standard `Cache-Control`, and supabase/storage's `x-metadata` (base64 of a JSON object, as supabase-js sends it). */
export const STORAGE_OBJECT_HEADER = {
  cacheControl: "cache-control",
  metadata: "x-metadata",
} as const;

/** Sizes of a file's caching and custom metadata. A metadata key is kept to characters that read unquoted in a SQL path such as `user_metadata->>'key'`. */
export const STORAGE_OBJECT_METADATA_LIMITS = {
  cacheControlMaxLength: 256,
  keyPattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
} as const;
