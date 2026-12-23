/** What one byte store has and another lacks. `equal_part_sizes`: every multipart part but the last must be one size (R2), so a session fixes its part size. `conditional_writes`: a put that refuses a key already holding bytes. `tus_data_store`: the store serves resumable uploads. */
export const STORAGE_BYTE_STORE_CAPABILITIES = [
  "equal_part_sizes",
  "conditional_writes",
  "tus_data_store",
] as const;
export type StorageByteStoreCapability =
  (typeof STORAGE_BYTE_STORE_CAPABILITIES)[number];

export const STORAGE_BYTE_STORE_CAPABILITY = {
  equalPartSizes: "equal_part_sizes",
  conditionalWrites: "conditional_writes",
  tusDataStore: "tus_data_store",
} as const satisfies {
  readonly [Key in string]: StorageByteStoreCapability;
};

/**
 * What a resumable upload keeps beside its key until it is finished or
 * swept: `info`, its length, offset and metadata; `part`, a tail shorter
 * than a part, held until the next write (`@tus/s3-store` 2.1.0 `infoKey`
 * and `partKey`).
 */
export const STORAGE_RESUMABLE_LEFTOVER_KINDS = ["info", "part"] as const;
export type StorageResumableLeftoverKind =
  (typeof STORAGE_RESUMABLE_LEFTOVER_KINDS)[number];
