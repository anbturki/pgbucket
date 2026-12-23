import type { S3Client } from "@aws-sdk/client-s3";
import type { S3ByteStoreLogger } from "./s3-settings";

const CALL_LOG_MIDDLEWARE = "byteStoreCallLog";
const CALL_MESSAGE = "byte store call";
const FAILED_CALL_MESSAGE = "byte store call failed";

function ignore(): void {}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function statusOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("$metadata" in value)) return null;
  const metadata = value.$metadata;
  if (typeof metadata !== "object" || metadata === null) return null;
  if (!("httpStatusCode" in metadata)) return null;
  return typeof metadata.httpStatusCode === "number"
    ? metadata.httpStatusCode
    : null;
}

/**
 * What the AWS SDK is handed as its `logger`: its logger middleware writes
 * each call's whole input and output (bodies, request ids) at info and error
 * (`@aws-sdk/core` `loggerMiddleware`), so those are dropped; only the
 * SDK's own text warnings (retries) pass, as text.
 */
export function sdkLoggerOf(logger: S3ByteStoreLogger): S3ByteStoreLogger {
  return {
    debug: ignore,
    info: ignore,
    error: ignore,
    warn: (...content: unknown[]) => {
      const text = content.filter(isText);
      if (text.length) logger.warn(text.join(" "));
    },
  };
}

/** Each call named by its operation, status and duration alone, at debug. */
export function withCallLog(client: S3Client, logger: S3ByteStoreLogger) {
  client.middlewareStack.add(
    (next, context) => async (args) => {
      const startedAt = performance.now();
      const fieldsOf = (answer: unknown) => ({
        operation: context.commandName,
        status: statusOf(answer),
        durationMs: Math.round(performance.now() - startedAt),
      });
      try {
        const result = await next(args);
        logger.debug(fieldsOf(result.output), CALL_MESSAGE);
        return result;
      } catch (error) {
        logger.debug(fieldsOf(error), FAILED_CALL_MESSAGE);
        throw error;
      }
    },
    { step: "initialize", name: CALL_LOG_MIDDLEWARE },
  );
  return client;
}
