/** What a signed URL lets its holder do (supabase/storage's token `scope`): read the one file, or write it. */
export const STORAGE_SIGNED_URL_SCOPES = ["download", "upload"] as const;

export type StorageSignedUrlScope = (typeof STORAGE_SIGNED_URL_SCOPES)[number];

export const STORAGE_SIGNED_URL_SCOPE = {
  download: "download",
  upload: "upload",
} as const satisfies { readonly [Scope in StorageSignedUrlScope]: Scope };

/** The query parameter a signed URL carries its token in (supabase/storage's `token`). */
export const STORAGE_SIGNED_URL_TOKEN_PARAMETER = "token";

/** A batch signs at most as many files as a batch delete names (S3 DeleteObjects' 1,000). */
export const STORAGE_SIGNED_URL_LIMITS = {
  batchMaxPaths: 1000,
} as const;
