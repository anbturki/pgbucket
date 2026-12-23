import {
  GetObjectCommand,
  PutObjectCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { HTTP_METHOD } from "../constants";
import type {
  PartTarget,
  PresignedRequest,
  PresignOptions,
  PresignPartOptions,
  PresignPutOptions,
} from "./byte-store";
import {
  requirePartNumber,
  requirePresignExpiry,
  requireSizeBytes,
} from "./byte-store-arguments";
import type { S3Context } from "./s3-context";

const CONTENT_TYPE_HEADER = "content-type";
const CONTENT_LENGTH_HEADER = "content-length";

/**
 * Headers the signature covers, so a client must send exactly these values.
 * The presigner leaves `content-type` unsigned unless asked
 * (`@aws-sdk/s3-request-presigner` `prepareRequest`); `signableHeaders`
 * overrides that (`RequestSigningArguments`, `@smithy/types`).
 */
const UPLOAD_SIGNED_HEADERS = new Set([
  CONTENT_TYPE_HEADER,
  CONTENT_LENGTH_HEADER,
]);
const PART_SIGNED_HEADERS = new Set([CONTENT_LENGTH_HEADER]);

export async function presignGet(
  context: S3Context,
  key: string,
  { expiresInSeconds }: PresignOptions,
): Promise<PresignedRequest> {
  const Key = context.pathOf(key);
  requirePresignExpiry(expiresInSeconds);
  const command = new GetObjectCommand({ Bucket: context.bucket, Key });
  const url = await getSignedUrl(context.presignClient, command, {
    expiresIn: expiresInSeconds,
  });
  return { method: HTTP_METHOD.get, url, headers: {} };
}

export async function presignPut(
  context: S3Context,
  key: string,
  { expiresInSeconds, sizeBytes, contentType }: PresignPutOptions,
): Promise<PresignedRequest> {
  const Key = context.pathOf(key);
  requirePresignExpiry(expiresInSeconds);
  requireSizeBytes(sizeBytes);
  const command = new PutObjectCommand({
    Bucket: context.bucket,
    Key,
    ContentLength: sizeBytes,
    ContentType: contentType,
  });
  const url = await getSignedUrl(context.presignClient, command, {
    expiresIn: expiresInSeconds,
    signableHeaders: UPLOAD_SIGNED_HEADERS,
  });
  const headers = {
    [CONTENT_TYPE_HEADER]: contentType,
    [CONTENT_LENGTH_HEADER]: String(sizeBytes),
  };
  return { method: HTTP_METHOD.put, url, headers };
}

export async function presignPart(
  context: S3Context,
  { key, uploadId, partNumber }: PartTarget,
  { expiresInSeconds, sizeBytes }: PresignPartOptions,
): Promise<PresignedRequest> {
  const Key = context.pathOf(key);
  requirePartNumber(partNumber);
  requirePresignExpiry(expiresInSeconds);
  requireSizeBytes(sizeBytes);
  const command = new UploadPartCommand({
    Bucket: context.bucket,
    Key,
    UploadId: uploadId,
    PartNumber: partNumber,
    ContentLength: sizeBytes,
  });
  const url = await getSignedUrl(context.presignClient, command, {
    expiresIn: expiresInSeconds,
    signableHeaders: PART_SIGNED_HEADERS,
  });
  const headers = { [CONTENT_LENGTH_HEADER]: String(sizeBytes) };
  return { method: HTTP_METHOD.put, url, headers };
}
