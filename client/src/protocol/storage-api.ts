/** The operation each route runs, as `storage.operation()` reads it in an access rule. Names follow supabase/storage (`src/http/routes/operations.ts`), so a rule written for it keeps working. */
export const STORAGE_OPERATIONS = [
  "storage.bucket.create",
  "storage.bucket.list",
  "storage.bucket.get",
  "storage.bucket.update",
  "storage.bucket.delete",
  "storage.bucket.empty",
  "storage.object.upload",
  "storage.object.upload_update",
  "storage.object.get_authenticated",
  "storage.object.get_public",
  "storage.object.info_authenticated",
  "storage.object.info_public",
  "storage.object.list",
  "storage.object.move",
  "storage.object.copy",
  "storage.object.delete",
  "storage.object.delete_many",
  "storage.object.sign",
  "storage.object.sign_many",
  "storage.object.sign_upload_url",
  "storage.object.get_signed",
  "storage.object.upload_signed",
  "storage.signing_key.rotate",
  "storage.policy.list",
  "storage.policy.create",
  "storage.policy.delete",
  "storage.multipart.create",
  "storage.multipart.get",
  "storage.multipart.sign_parts",
  "storage.multipart.list_parts",
  "storage.multipart.complete",
  "storage.multipart.abort",
  "storage.tus.upload.create",
  "storage.tus.upload.part",
  "storage.tus.upload.get",
  "storage.tus.upload.delete",
] as const;

export type StorageOperation = (typeof STORAGE_OPERATIONS)[number];

export const STORAGE_OPERATION = {
  bucketCreate: "storage.bucket.create",
  bucketList: "storage.bucket.list",
  bucketGet: "storage.bucket.get",
  bucketUpdate: "storage.bucket.update",
  bucketDelete: "storage.bucket.delete",
  bucketEmpty: "storage.bucket.empty",
  objectUpload: "storage.object.upload",
  objectUploadUpdate: "storage.object.upload_update",
  objectGetAuthenticated: "storage.object.get_authenticated",
  objectGetPublic: "storage.object.get_public",
  objectInfoAuthenticated: "storage.object.info_authenticated",
  objectInfoPublic: "storage.object.info_public",
  objectList: "storage.object.list",
  objectMove: "storage.object.move",
  objectCopy: "storage.object.copy",
  objectDelete: "storage.object.delete",
  objectDeleteMany: "storage.object.delete_many",
  objectSign: "storage.object.sign",
  objectSignMany: "storage.object.sign_many",
  objectSignUploadUrl: "storage.object.sign_upload_url",
  objectGetSigned: "storage.object.get_signed",
  objectUploadSigned: "storage.object.upload_signed",
  signingKeyRotate: "storage.signing_key.rotate",
  policyList: "storage.policy.list",
  policyCreate: "storage.policy.create",
  policyDelete: "storage.policy.delete",
  multipartCreate: "storage.multipart.create",
  multipartGet: "storage.multipart.get",
  multipartSignParts: "storage.multipart.sign_parts",
  multipartListParts: "storage.multipart.list_parts",
  multipartComplete: "storage.multipart.complete",
  multipartAbort: "storage.multipart.abort",
  tusUploadCreate: "storage.tus.upload.create",
  tusUploadPart: "storage.tus.upload.part",
  tusUploadGet: "storage.tus.upload.get",
  tusUploadDelete: "storage.tus.upload.delete",
} as const satisfies Record<string, StorageOperation>;

/** Who a statement runs as: a publishable key `anon`, a verified user token `authenticated`, a secret key the server's own login, which row level security does not bind. */
export const STORAGE_PRINCIPAL_KINDS = [
  "anon",
  "authenticated",
  "service",
] as const;

export type StoragePrincipalKind = (typeof STORAGE_PRINCIPAL_KINDS)[number];

export const STORAGE_PRINCIPAL_KIND = {
  anon: "anon",
  authenticated: "authenticated",
  service: "service",
} as const satisfies { readonly [Kind in StoragePrincipalKind]: Kind };

/** Where an object list folds names into folders: the path separator, as a file browser shows them. */
export const STORAGE_LIST_DELIMITERS = ["/"] as const;

export type StorageListDelimiter = (typeof STORAGE_LIST_DELIMITERS)[number];

/** What one entry of an object list is: a folder (a shared prefix up to the delimiter) or an object. */
export const STORAGE_LIST_ENTRY_KINDS = ["folder", "object"] as const;

export type StorageListEntryKind = (typeof STORAGE_LIST_ENTRY_KINDS)[number];

export const STORAGE_LIST_ENTRY_KIND = {
  folder: "folder",
  object: "object",
} as const satisfies { readonly [Kind in StorageListEntryKind]: Kind };

/** The path segments under `STORAGE_PATH_PREFIX` (supabase/storage's route names, so its clients find them). */
export const STORAGE_API_SEGMENT = {
  bucket: "bucket",
  object: "object",
  empty: "empty",
  public: "public",
  authenticated: "authenticated",
  info: "info",
  list: "list",
  move: "move",
  copy: "copy",
  policy: "policy",
  test: "test",
  sign: "sign",
  upload: "upload",
  signingKey: "signing_key",
  rotate: "rotate",
  multipart: "multipart",
  parts: "parts",
  complete: "complete",
  resumable: "resumable",
} as const;

/** Bucket names a path reads as a route word after `/object/`, so no bucket may take one. */
export const STORAGE_RESERVED_BUCKET_NAMES = [
  STORAGE_API_SEGMENT.public,
  STORAGE_API_SEGMENT.authenticated,
  STORAGE_API_SEGMENT.info,
  STORAGE_API_SEGMENT.list,
  STORAGE_API_SEGMENT.sign,
  STORAGE_API_SEGMENT.upload,
] as const;

/** A bucket name: letters, digits, `.`, `_` and `-`, starting with a letter or digit, so it sits in a URL path unescaped. */
export const STORAGE_BUCKET_NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$";

/** Object names: S3's and R2's 1,024-byte key limit (AWS, "Naming Amazon S3 objects"). Bucket names: supabase/storage's 100 characters (`0037-add-bucket-name-length-trigger.sql`). Lists: S3 ListObjectsV2's `MaxKeys`; a batch delete: S3 DeleteObjects' 1,000 names; one request signs at most S3 ListParts' `MaxParts` page of part URLs. */
export const STORAGE_API_LIMITS = {
  objectNameMaxBytes: 1024,
  maxCorsOrigins: 100,
  corsOriginMaxLength: 255,
  listDefaultLimit: 100,
  listMaxLimit: 1000,
  searchMaxLength: 1024,
  delimiterMaxLength: 16,
  deleteMaxNames: 1000,
  partNumbersPerSign: 1000,
} as const;

/** The conditional request headers an upload or a copy honours on its target (RFC 9110 section 13.1), as S3's conditional writes take them. */
export const STORAGE_CONDITION_HEADER = {
  ifMatch: "if-match",
  ifNoneMatch: "if-none-match",
} as const;

/** The header that turns a POST upload into an overwrite (supabase/storage's `x-upsert`). */
export const STORAGE_UPSERT_HEADER = "x-upsert";

/** The TUS 1.0.0 headers a resumable upload sends or is answered with (tus.io resumable upload protocol 1.0.0: core, Creation, Expiration). */
export const STORAGE_TUS_HEADER = {
  tusResumable: "tus-resumable",
  uploadLength: "upload-length",
  uploadMetadata: "upload-metadata",
  uploadOffset: "upload-offset",
  uploadExpires: "upload-expires",
} as const;

/** The query parameter that asks a download to be saved, with an optional file name (supabase/storage's `download`). */
export const STORAGE_DOWNLOAD_PARAMETER = "download";
