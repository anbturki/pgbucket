import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { STORAGE_BYTE_STORE_CAPABILITY } from "../constants";
import { checkHealth } from "./adapter-health";
import type { ByteStore, ResumableUploads } from "./byte-store";
import { type S3Context, s3ContextOf } from "./s3-context";
import { listKeys, listMultipartUploads } from "./s3-listing";
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  listParts,
  uploadPart,
} from "./s3-multipart";
import {
  copyObject,
  deleteObject,
  getObject,
  headObject,
  putObject,
} from "./s3-objects";
import { presignGet, presignPart, presignPut } from "./s3-presign";
import {
  deleteResumableLeftover,
  listResumableLeftovers,
} from "./s3-resumable-leftovers";
import { resumableDataStoreOf } from "./s3-resumable-store";
import type { S3ByteStoreConfig } from "./s3-settings";

/** Resumable uploads where the install declared `tus_data_store`; the TUS library then reaches the store with the adapter's own checked settings. */
function resumableOf(context: S3Context): ResumableUploads | undefined {
  const offered = context.capabilities.includes(
    STORAGE_BYTE_STORE_CAPABILITY.tusDataStore,
  );
  if (!offered) return undefined;
  return {
    dataStore: ({ partSizeBytes }) =>
      resumableDataStoreOf(context, partSizeBytes),
    listLeftovers: (installationId, options) =>
      listResumableLeftovers(context, installationId, options),
    deleteLeftover: (leftover) => deleteResumableLeftover(context, leftover),
  };
}

/**
 * The `s3` kind on the AWS SDK for JavaScript v3: AWS S3, R2 or a self-hosted
 * S3 server by endpoint. A put sends its body with its declared length, so a store
 * keeps it only whole; presigned uploads sign `content-length` (and
 * `content-type`), so a client cannot send more than the size checked
 * against the bucket. An outage (no answer, a 5xx, throttling) answers
 * `AppError("unavailable")`.
 */
export function createS3ByteStore(config: S3ByteStoreConfig): ByteStore {
  const context = s3ContextOf(config);
  const headBucket = new HeadBucketCommand({ Bucket: context.bucket });
  return {
    capabilities: context.capabilities,
    resumable: resumableOf(context),
    health: () => checkHealth(() => context.client.send(headBucket)),
    put: (key, body, options) => putObject(context, key, body, options),
    get: (key, range) => getObject(context, key, range),
    head: (key) => headObject(context, key),
    delete: (key) => deleteObject(context, key),
    copy: (fromKey, toKey) => copyObject(context, fromKey, toKey),
    presignGet: (key, options) => presignGet(context, key, options),
    presignPut: (key, options) => presignPut(context, key, options),
    createMultipart: (key, options) => createMultipart(context, key, options),
    presignPart: (part, options) => presignPart(context, part, options),
    uploadPart: (part, body, options) =>
      uploadPart(context, part, body, options),
    listParts: (upload) => listParts(context, upload),
    completeMultipart: (upload, parts) =>
      completeMultipart(context, upload, parts),
    abortMultipart: (upload) => abortMultipart(context, upload),
    listKeys: (installationId, options) =>
      listKeys(context, installationId, options),
    listMultipartUploads: (installationId, options) =>
      listMultipartUploads(context, installationId, options),
  };
}
