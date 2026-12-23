/** Who may read a bucket's objects without a policy granting it: only callers its policies admit, or anyone through the public download path. */
export const STORAGE_BUCKET_ACCESS_LEVELS = ["private", "public_read"] as const;

export type StorageBucketAccessLevel =
  (typeof STORAGE_BUCKET_ACCESS_LEVELS)[number];

export const STORAGE_BUCKET_ACCESS_LEVEL = {
  private: "private",
  publicRead: "public_read",
} as const satisfies Record<string, StorageBucketAccessLevel>;
