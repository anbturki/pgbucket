import type { S3Client, S3ClientConfig } from "@aws-sdk/client-s3";
import type { StorageByteStoreCapability } from "../constants";
import { byteFolderOf, isByteKey, requireByteKey } from "./byte-key";
import { prefixOf, s3ClientsOf } from "./s3-client";
import type { S3ByteStoreConfig } from "./s3-settings";

/** What every call of the `s3` kind needs: its clients, its bucket and where a key is kept. */
export interface S3Context {
  readonly client: S3Client;
  readonly presignClient: S3Client;
  /** `client`'s settings, checked: for a library that builds its own client. */
  readonly clientConfig: S3ClientConfig;
  readonly bucket: string;
  readonly capabilities: readonly StorageByteStoreCapability[];
  /** The stored path of a key, refused unless it follows the key grammar. */
  pathOf(key: string): string;
  /** What every stored path of an installation's keys starts with. */
  folderPathOf(installationId: string): string;
  /** The key a stored path holds; `null` for one outside the prefix or the key grammar. */
  keyOf(path: string): string | null;
}

/** Checks every setting first, so a store that cannot work refuses to boot. */
export function s3ContextOf(config: S3ByteStoreConfig): S3Context {
  const prefix = prefixOf(config.prefix);
  const { client, presignClient, clientConfig } = s3ClientsOf(config);
  return {
    client,
    presignClient,
    clientConfig,
    bucket: config.bucket,
    capabilities: [...config.capabilities],
    pathOf(key) {
      requireByteKey(key);
      return `${prefix}${key}`;
    },
    folderPathOf: (installationId) =>
      `${prefix}${byteFolderOf(installationId)}`,
    keyOf(path) {
      if (!path.startsWith(prefix)) return null;
      const key = path.slice(prefix.length);
      return isByteKey(key) ? key : null;
    },
  };
}
