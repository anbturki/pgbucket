import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { STORAGE_BYTE_STORE_CAPABILITY } from "../constants";
import type {
  ByteObject,
  ByteObjectRead,
  ByteRange,
  PutOptions,
} from "./byte-store";
import { requireRange } from "./byte-store-arguments";
import {
  ByteKeyTakenError,
  ByteRangeRefusedError,
  ByteSizeMismatchError,
  ByteStoreCapabilityMissingError,
} from "./byte-store-errors";
import { isS3Error, S3_ERROR, s3FailureOf } from "./s3-byte-store-failures";
import { sendSized } from "./s3-calls";
import type { S3Context } from "./s3-context";

/** S3's conditional create: `If-None-Match: *` answers 412 for a key that holds bytes (PutObject `IfNoneMatch`, `@aws-sdk/client-s3` 3.1161.0 `models_0.d.ts`). */
const ANY_EXISTING_OBJECT = "*";

/** `bytes=first-last`, inclusive (RFC 9110 section 14.1.2). */
function rangeHeaderOf(range: ByteRange): string {
  return `bytes=${range.offset}-${range.offset + range.length - 1}`;
}

const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/;

/** The range served and the whole size, from `Content-Range` when the store answered one. */
function servedOf(contentRange: string | undefined, contentLength: number) {
  const match = CONTENT_RANGE.exec(contentRange ?? "");
  if (match === null) {
    const served = { offset: 0, length: contentLength };
    return { served, sizeBytes: contentLength };
  }
  const [, first = "0", last = "0", total = "0"] = match;
  const offset = Number(first);
  const served = { offset, length: Number(last) - offset + 1 };
  return { served, sizeBytes: Number(total) };
}

function emptyBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({ start: (controller) => controller.close() });
}

export async function putObject(
  context: S3Context,
  key: string,
  body: ReadableStream<Uint8Array>,
  { sizeBytes, contentType, onlyIfAbsent }: PutOptions,
): Promise<ByteObject> {
  const Key = context.pathOf(key);
  const conditional = STORAGE_BYTE_STORE_CAPABILITY.conditionalWrites;
  if (onlyIfAbsent && !context.capabilities.includes(conditional)) {
    throw new ByteStoreCapabilityMissingError(conditional);
  }
  const IfNoneMatch = onlyIfAbsent ? ANY_EXISTING_OBJECT : undefined;
  const command = (Body: PutObjectCommand["input"]["Body"]) =>
    new PutObjectCommand({
      Bucket: context.bucket,
      Key,
      Body,
      ContentLength: sizeBytes,
      ContentType: contentType,
      IfNoneMatch,
    });
  try {
    const out = await sendSized(body, sizeBytes, (Body, abortSignal) =>
      context.client.send(command(Body), { abortSignal }),
    );
    return { sizeBytes, contentType, etag: out.ETag ?? "" };
  } catch (error) {
    if (error instanceof ByteSizeMismatchError) throw error;
    if (isS3Error(error, S3_ERROR.preconditionFailed)) {
      throw new ByteKeyTakenError();
    }
    throw s3FailureOf(error);
  }
}

function getFailureOf(error: unknown): unknown {
  if (isS3Error(error, S3_ERROR.invalidRange)) {
    return new ByteRangeRefusedError();
  }
  return s3FailureOf(error);
}

export async function getObject(
  context: S3Context,
  key: string,
  range?: ByteRange,
): Promise<ByteObjectRead | null> {
  const Key = context.pathOf(key);
  if (range !== undefined) requireRange(range);
  const Range = range === undefined ? undefined : rangeHeaderOf(range);
  const command = new GetObjectCommand({ Bucket: context.bucket, Key, Range });
  try {
    const out = await context.client.send(command);
    const { served, sizeBytes } = servedOf(
      out.ContentRange,
      out.ContentLength ?? 0,
    );
    const object = {
      sizeBytes,
      contentType: out.ContentType ?? "",
      etag: out.ETag ?? "",
    };
    const body = out.Body?.transformToWebStream() ?? emptyBody();
    return { object, served, body };
  } catch (error) {
    if (isS3Error(error, S3_ERROR.noSuchKey)) return null;
    throw getFailureOf(error);
  }
}

export async function headObject(
  context: S3Context,
  key: string,
): Promise<ByteObject | null> {
  const Key = context.pathOf(key);
  const command = new HeadObjectCommand({ Bucket: context.bucket, Key });
  try {
    const out = await context.client.send(command);
    return {
      sizeBytes: out.ContentLength ?? 0,
      contentType: out.ContentType ?? "",
      etag: out.ETag ?? "",
    };
  } catch (error) {
    if (isS3Error(error, S3_ERROR.notFound, S3_ERROR.noSuchKey)) return null;
    throw s3FailureOf(error);
  }
}

export async function deleteObject(
  context: S3Context,
  key: string,
): Promise<void> {
  const Key = context.pathOf(key);
  const command = new DeleteObjectCommand({ Bucket: context.bucket, Key });
  try {
    await context.client.send(command);
  } catch (error) {
    if (isS3Error(error, S3_ERROR.noSuchKey)) return;
    throw s3FailureOf(error);
  }
}

export async function copyObject(
  context: S3Context,
  fromKey: string,
  toKey: string,
): Promise<ByteObject | null> {
  const CopySource = `${context.bucket}/${context.pathOf(fromKey)}`;
  const Key = context.pathOf(toKey);
  const command = new CopyObjectCommand({
    Bucket: context.bucket,
    Key,
    CopySource,
  });
  try {
    await context.client.send(command);
  } catch (error) {
    if (isS3Error(error, S3_ERROR.noSuchKey)) return null;
    throw s3FailureOf(error);
  }
  return headObject(context, toKey);
}
