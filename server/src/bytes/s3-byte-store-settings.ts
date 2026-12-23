import type { StorageByteStoreCapability } from "../constants";

/** The bucket and how to reach it. */
export interface S3ByteStoreSettings {
  readonly bucket: string;
  /** Every key is kept under `<prefix>/`; empty for the bucket's root. */
  readonly prefix: string;
  /** Unset for AWS S3; R2's or another store's S3 endpoint otherwise. */
  readonly endpoint?: string;
  /** Where clients reach the store, when it differs from `endpoint` (a store on an internal network); presigned URLs name it. */
  readonly presignEndpoint?: string;
  readonly region: string;
  /** `https://host/bucket/key` instead of `https://bucket.host/key`: a store with no per-bucket host names, as most self-hosted S3 servers are. */
  readonly forcePathStyle: boolean;
  /** Hosts reached over plain HTTP besides loopback: a store on your own network. */
  readonly plaintextHosts: readonly string[];
  readonly credentials: {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
  };
  /** What this store offers: S3-compatible stores differ (R2 needs equal part sizes, AWS does not). */
  readonly capabilities: readonly StorageByteStoreCapability[];
}
