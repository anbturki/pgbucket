import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  ListPartsCommand,
  type Part,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import type {
  ByteObject,
  CompletedPart,
  MultipartTarget,
  MultipartUpload,
  PartTarget,
  UploadedPart,
} from "./byte-store";
import { requirePartNumber } from "./byte-store-arguments";
import {
  ByteSizeMismatchError,
  MultipartPartsRefusedError,
  MultipartUploadMissingError,
} from "./byte-store-errors";
import { isS3Error, S3_ERROR, s3FailureOf } from "./s3-byte-store-failures";
import { outagesOf, sendSized } from "./s3-calls";
import type { S3Context } from "./s3-context";
import { headObject } from "./s3-objects";

/** The completions S3 refuses for its parts: a part never uploaded or a wrong etag, out of order, or one but the last too small. */
const REFUSED_PARTS = [
  S3_ERROR.invalidPart,
  S3_ERROR.invalidPartOrder,
  S3_ERROR.entityTooSmall,
] as const;

/** A missing upload reads as `MultipartUploadMissingError`; an outage as `unavailable`. */
function multipartFailureOf(error: unknown): unknown {
  if (error instanceof ByteSizeMismatchError) return error;
  if (isS3Error(error, S3_ERROR.noSuchUpload)) {
    return new MultipartUploadMissingError();
  }
  return s3FailureOf(error);
}

async function uploadCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw multipartFailureOf(error);
  }
}

function uploadedPartOf(part: Part): UploadedPart {
  return {
    partNumber: part.PartNumber ?? 0,
    etag: part.ETag ?? "",
    sizeBytes: part.Size ?? 0,
  };
}

export async function createMultipart(
  context: S3Context,
  key: string,
  { contentType }: { readonly contentType: string },
): Promise<MultipartUpload> {
  const command = new CreateMultipartUploadCommand({
    Bucket: context.bucket,
    Key: context.pathOf(key),
    ContentType: contentType,
  });
  const out = await outagesOf(() => context.client.send(command));
  return { uploadId: out.UploadId ?? "" };
}

export function uploadPart(
  context: S3Context,
  { key, uploadId, partNumber }: PartTarget,
  body: ReadableStream<Uint8Array>,
  { sizeBytes }: { readonly sizeBytes: number },
): Promise<UploadedPart> {
  const Key = context.pathOf(key);
  requirePartNumber(partNumber);
  return uploadCall(async () => {
    const out = await sendSized(body, sizeBytes, (Body, abortSignal) => {
      const input = {
        Bucket: context.bucket,
        Key,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body,
        ContentLength: sizeBytes,
      };
      return context.client.send(new UploadPartCommand(input), { abortSignal });
    });
    return { partNumber, etag: out.ETag ?? "", sizeBytes };
  });
}

/** Every part, page after page (S3 lists at most 1,000 a page, AWS "Amazon S3 multipart upload limits"). */
export async function listParts(
  context: S3Context,
  { key, uploadId }: MultipartTarget,
): Promise<UploadedPart[]> {
  const Key = context.pathOf(key);
  const parts: UploadedPart[] = [];
  let PartNumberMarker: string | undefined;
  do {
    const input = {
      Bucket: context.bucket,
      Key,
      UploadId: uploadId,
      PartNumberMarker,
    };
    const page = await uploadCall(() =>
      context.client.send(new ListPartsCommand(input)),
    );
    for (const part of page.Parts ?? []) parts.push(uploadedPartOf(part));
    PartNumberMarker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
  } while (PartNumberMarker !== undefined);
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

export async function completeMultipart(
  context: S3Context,
  { key, uploadId }: MultipartTarget,
  parts: readonly CompletedPart[],
): Promise<ByteObject> {
  const Parts = parts.map(({ partNumber, etag }) => ({
    PartNumber: partNumber,
    ETag: etag,
  }));
  const command = new CompleteMultipartUploadCommand({
    Bucket: context.bucket,
    Key: context.pathOf(key),
    UploadId: uploadId,
    MultipartUpload: { Parts },
  });
  try {
    await context.client.send(command);
  } catch (error) {
    if (isS3Error(error, ...REFUSED_PARTS))
      throw new MultipartPartsRefusedError();
    throw multipartFailureOf(error);
  }
  const object = await headObject(context, key);
  if (object === null) throw new MultipartUploadMissingError();
  return object;
}

export async function abortMultipart(
  context: S3Context,
  { key, uploadId }: MultipartTarget,
): Promise<void> {
  const command = new AbortMultipartUploadCommand({
    Bucket: context.bucket,
    Key: context.pathOf(key),
    UploadId: uploadId,
  });
  try {
    await context.client.send(command);
  } catch (error) {
    if (isS3Error(error, S3_ERROR.noSuchUpload)) return;
    throw s3FailureOf(error);
  }
}
