import { AppError } from "../errors";

/**
 * The S3 error codes the adapter answers itself. The AWS SDK raises each
 * failed call as an `S3ServiceException` whose `name` is the answer's XML
 * `Code` (a HEAD answer has no body, so a missing key there is `NotFound`)
 * and whose `$metadata.httpStatusCode` is the status (`@aws-sdk/client-s3`
 * 3.1161.0 `models/errors.d.ts`; AWS, "Error responses").
 */
export const S3_ERROR = {
  noSuchKey: "NoSuchKey",
  notFound: "NotFound",
  noSuchUpload: "NoSuchUpload",
  invalidRange: "InvalidRange",
  invalidPart: "InvalidPart",
  invalidPartOrder: "InvalidPartOrder",
  entityTooSmall: "EntityTooSmall",
  preconditionFailed: "PreconditionFailed",
} as const;

type S3ErrorName = (typeof S3_ERROR)[keyof typeof S3_ERROR];

/** The throttling codes the AWS SDKs retry (botocore `retries/standard.py`, `_THROTTLED_ERROR_CODES`). */
const THROTTLING_NAMES: ReadonlySet<string> = new Set([
  "SlowDown",
  "Throttling",
  "ThrottlingException",
  "RequestThrottled",
  "TooManyRequestsException",
  "RequestLimitExceeded",
  "BandwidthLimitExceeded",
  "RequestTimeout",
  "RequestTimeoutException",
]);

const FIRST_SERVER_STATUS = 500;
const TOO_MANY_REQUESTS_STATUS = 429;

/**
 * The SDK's retry middleware puts `$metadata` on every error of a call it
 * sent, a socket error included (`{ attempts, totalRetryDelay }`, no status);
 * an error without it did not come from the store.
 */
function metadataOf(error: Error): object | null {
  const metadata: unknown = Reflect.get(error, "$metadata");
  return typeof metadata === "object" ? metadata : null;
}

export function isS3Error(error: unknown, ...names: S3ErrorName[]): boolean {
  if (!(error instanceof Error)) return false;
  return names.some((name) => name === error.name);
}

/** No answer at all (a socket error carries no status), a 5xx, or throttling. */
function isOutage(error: Error): boolean {
  const metadata = metadataOf(error);
  if (metadata === null) return false;
  const status: unknown = Reflect.get(metadata, "httpStatusCode");
  if (typeof status !== "number") return true;
  if (status >= FIRST_SERVER_STATUS) return true;
  if (status === TOO_MANY_REQUESTS_STATUS) return true;
  return THROTTLING_NAMES.has(error.name);
}

/** An outage of the whole store becomes `unavailable` (the original as its cause); any other refusal passes through as raised. */
export function s3FailureOf(error: unknown): unknown {
  if (!(error instanceof Error) || !isOutage(error)) return error;
  return new AppError("unavailable", { cause: error });
}
