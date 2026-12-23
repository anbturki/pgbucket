import type { S3ByteStoreSettings } from "./s3-byte-store-settings";

type LogMethod = (...content: unknown[]) => void;

/** The server's logger; without one the AWS SDK writes its warnings to `console` (`@smithy/core` retry middleware). */
export interface S3ByteStoreLogger {
  readonly debug: LogMethod;
  readonly info: LogMethod;
  readonly warn: LogMethod;
  readonly error: LogMethod;
}

export interface S3ByteStoreConfig extends S3ByteStoreSettings {
  readonly logger: S3ByteStoreLogger;
}
