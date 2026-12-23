import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { isLoopbackHost } from "../constants";
import { sdkLoggerOf, withCallLog } from "./s3-call-log";
import type { S3ByteStoreConfig } from "./s3-settings";

/** Thrown at construction, so an install with an unusable store setting refuses to boot. */
export class S3ByteStoreConfigError extends Error {
  constructor(reason: string) {
    super(`refusing the byte store's settings: ${reason}`);
    this.name = "S3ByteStoreConfigError";
  }
}

const PREFIX = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;
const MAX_PREFIX_LENGTH = 512;

const HTTPS_PROTOCOL = "https:";
const HTTP_PROTOCOL = "http:";

export function prefixOf(prefix: string): string {
  if (prefix === "") return "";
  const isPrefix = prefix.length <= MAX_PREFIX_LENGTH && PREFIX.test(prefix);
  if (!isPrefix) {
    throw new S3ByteStoreConfigError(
      `the prefix must be "/"-separated segments of letters, digits, "_" and "-", at most ${MAX_PREFIX_LENGTH} characters`,
    );
  }
  return `${prefix}/`;
}

/** The secret key signs every request and bodies are customer data: plain HTTP only to a host the install named. */
function endpointOf(
  endpoint: string | undefined,
  plaintextHosts: readonly string[],
): string | undefined {
  if (endpoint === undefined) return undefined;
  if (!URL.canParse(endpoint)) {
    throw new S3ByteStoreConfigError("an endpoint must be a URL");
  }
  const { protocol, hostname } = new URL(endpoint);
  const isAllowedPlaintext =
    isLoopbackHost(hostname) || plaintextHosts.includes(hostname);
  const isAllowed =
    protocol === HTTPS_PROTOCOL ||
    (protocol === HTTP_PROTOCOL && isAllowedPlaintext);
  if (!isAllowed) {
    throw new S3ByteStoreConfigError(
      "an endpoint must be https, or http on a loopback or listed plaintext host",
    );
  }
  return endpoint;
}

/**
 * Checksums only where S3 requires one: the SDK's default adds a CRC32 to
 * every upload, which a presigned URL would then demand from the browser,
 * and which some S3 stores refuse (`requestChecksumCalculation`,
 * `@aws-sdk/client-s3` `runtimeConfig.d.ts`).
 */
const CHECKSUMS_WHEN_REQUIRED = "WHEN_REQUIRED";

function clientConfigOf(
  config: S3ByteStoreConfig,
  endpoint: string | undefined,
): S3ClientConfig {
  return {
    region: config.region,
    endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: config.credentials,
    logger: sdkLoggerOf(config.logger),
    requestChecksumCalculation: CHECKSUMS_WHEN_REQUIRED,
    responseChecksumValidation: CHECKSUMS_WHEN_REQUIRED,
  };
}

/** One client for the adapter's own calls, one for the URLs it signs for clients, and the settings of the first for a library that makes its own (`@tus/s3-store`). */
export function s3ClientsOf(config: S3ByteStoreConfig) {
  const endpoint = endpointOf(config.endpoint, config.plaintextHosts);
  const presignEndpoint =
    endpointOf(config.presignEndpoint, config.plaintextHosts) ?? endpoint;
  const clientConfig = clientConfigOf(config, endpoint);
  return {
    clientConfig,
    client: withCallLog(new S3Client(clientConfig), config.logger),
    presignClient: new S3Client(clientConfigOf(config, presignEndpoint)),
  };
}
