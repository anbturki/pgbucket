import { StorageApiError } from "./api-error";
import { createMultipartTransport } from "./multipart-transport";
import type { ErrorCode } from "./protocol";
import { createBucketCalls } from "./storage-buckets";
import type { StorageFileFields } from "./storage-file-fields";
import {
  blobOf,
  createFileCalls,
  type StorageBody,
  uploadToSignedUrl,
} from "./storage-files";
import { createSignedUrlCalls } from "./storage-signed-urls";
import { createStorageTransport } from "./storage-transport";
import type { SignedUrl, StorageObject } from "./storage-types";
import {
  DEFAULT_UPLOAD_TASK,
  startUploadTask,
  type UploadTask,
  type UploadTaskOptions,
} from "./upload-task";

export interface StorageClientOptions {
  /** The server's URL. */
  readonly url: string;
  /** A publishable key in a browser or a phone (each call then runs under the bucket's access rules), a secret key on a server. */
  readonly apiKey: string;
  /** The signed-in user's access token; files are then read and written as that user. Default: none. */
  readonly accessToken?: () => Promise<string | null>;
  readonly fetch?: (request: Request) => Promise<Response>;
}

export interface ResumableUploadOptions
  extends UploadTaskOptions,
    StorageFileFields {
  /** Default: the `Blob`'s own type, else the server's guess from the name. */
  readonly contentType?: string;
  readonly upsert?: boolean;
}

function contentTypeOf(body: Blob, given: string | undefined) {
  if (given !== undefined) return given;
  return body.type === "" ? undefined : body.type;
}

/** `.storage`: buckets, and each bucket's files through `from(bucket)`. */
export function createStorageClient(options: StorageClientOptions) {
  const transport = createStorageTransport({
    origin: new URL(options.url).origin,
    apiKey: options.apiKey,
    accessToken: options.accessToken ?? (async () => null),
    fetch: options.fetch ?? ((request) => fetch(request)),
  });

  function from(bucket: string) {
    return {
      ...createFileCalls({ transport, bucket }),
      ...createSignedUrlCalls(transport, bucket),
      /** Uploads in parts the server keeps, so a dropped connection or a `pause()` loses only the parts in flight. Works for any size. */
      uploadResumable(
        path: string,
        body: StorageBody,
        uploadOptions: ResumableUploadOptions = {},
      ): UploadTask {
        const file = blobOf(body);
        const concurrency =
          uploadOptions.concurrency ?? DEFAULT_UPLOAD_TASK.concurrency;
        const target = {
          bucket,
          path,
          file,
          contentType: contentTypeOf(file, uploadOptions.contentType),
          upsert: uploadOptions.upsert === true,
          cacheControl: uploadOptions.cacheControl,
          metadata: uploadOptions.metadata,
        };
        const multipart = createMultipartTransport(transport, concurrency);
        return startUploadTask(multipart, target, uploadOptions);
      },
    };
  }

  return {
    ...createBucketCalls(transport),
    from,
    /** Sends a file to a URL from `createSignedUploadUrl`, with no key. */
    uploadToSignedUrl: (
      signed: SignedUrl,
      body: StorageBody,
    ): Promise<StorageObject> => uploadToSignedUrl(transport, signed, body),
  };
}

export type StorageClient = ReturnType<typeof createStorageClient>;
export type BucketFiles = ReturnType<StorageClient["from"]>;

/** Whether `error` is a storage refusal (RFC 9457 problem details), and with `code` given, that refusal; codes are stable and never reused. */
export function isStorageError(
  error: unknown,
  code?: ErrorCode,
): error is StorageApiError {
  if (!(error instanceof StorageApiError)) return false;
  return code === undefined || error.code === code;
}
