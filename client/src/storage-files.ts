import { refusalOf } from "./api-error";
import { isFields } from "./guards";
import {
  STORAGE_CONDITION_HEADER,
  STORAGE_UPSERT_HEADER,
  type StorageListDelimiter,
} from "./protocol";
import type {
  StorageListOptions,
  StorageWriteOptions,
} from "./storage-buckets";
import { fileHeadersOf, type StorageFileFields } from "./storage-file-fields";
import {
  jsonBody,
  type StorageCall,
  type StorageTransport,
} from "./storage-transport";
import {
  answerOf,
  listEntryOf,
  objectOf,
  pageOf,
  type SignedUrl,
  type StorageListEntry,
  type StorageObject,
  type StoragePage,
} from "./storage-types";

/** A file's bytes as an upload takes them. */
export type StorageBody = Blob | ArrayBuffer | Uint8Array<ArrayBuffer> | string;

export interface UploadOptions extends StorageWriteOptions, StorageFileFields {
  /** Default: the `Blob`'s own type, else the server's guess from the name. */
  readonly contentType?: string;
  /** Replace a file of the same name instead of refusing `storage_object_already_exists`. */
  readonly upsert?: boolean;
  /** Write only over the file whose etag this is (RFC 9110 section 13.1.1). */
  readonly ifMatch?: string;
  /** Write only where no file of the name is (RFC 9110 section 13.1.2, `If-None-Match: *`). */
  readonly onlyIfAbsent?: boolean;
  readonly signal?: AbortSignal;
}

export interface ListOptions extends StorageListOptions {
  /** Only names that start with it. */
  readonly prefix?: string;
  /** Only names that hold it. */
  readonly search?: string;
  /** Folds names into folders at it. */
  readonly delimiter?: StorageListDelimiter;
}

export interface TransferOptions extends StorageWriteOptions {
  /** Default: the same bucket. */
  readonly destinationBucket?: string;
}

export interface CopyOptions extends TransferOptions {
  readonly upsert?: boolean;
}

export interface SignOptions {
  /** Seconds the URL works for; default and ceiling are the server's settings. */
  readonly expiresIn?: number;
}

export interface SignUploadOptions extends SignOptions {
  readonly contentType?: string;
  readonly maxSizeBytes?: number;
  readonly upsert?: boolean;
}

const OBJECT = "a file's details";
const ANY_TAG = "*";
const TRUE = "true";

export function blobOf(body: StorageBody, contentType?: string): Blob {
  if (body instanceof Blob && contentType === undefined) return body;
  return new Blob([body], { type: contentType });
}

type WriteConditions = Pick<
  UploadOptions,
  "upsert" | "ifMatch" | "onlyIfAbsent"
>;

function writeHeaders(options: WriteConditions): Record<string, string> {
  const headers: Record<string, string> = {};
  if (options.upsert === true) headers[STORAGE_UPSERT_HEADER] = TRUE;
  if (options.ifMatch !== undefined) {
    headers[STORAGE_CONDITION_HEADER.ifMatch] = options.ifMatch;
  }
  if (options.onlyIfAbsent === true) {
    headers[STORAGE_CONDITION_HEADER.ifNoneMatch] = ANY_TAG;
  }
  return headers;
}

function deletedOf(value: unknown): readonly StorageObject[] | null {
  if (!isFields(value) || !Array.isArray(value.deleted)) return null;
  const deleted = value.deleted.map(objectOf);
  return deleted.every((each) => each !== null) ? deleted : null;
}

interface FileTarget {
  readonly transport: StorageTransport;
  readonly bucket: string;
}

function objectCall(target: FileTarget, path: string) {
  return { params: { bucket: target.bucket, name: path } };
}

async function objectAnswer(
  target: FileTarget,
  call: StorageCall,
): Promise<StorageObject> {
  return answerOf(await target.transport.json(call), objectOf, OBJECT);
}

/** Sends `body` to a signed upload URL as given; answers the file written. */
export async function uploadToSignedUrl(
  transport: StorageTransport,
  signed: SignedUrl,
  body: StorageBody,
): Promise<StorageObject> {
  const request = new Request(signed.url, {
    method: signed.method,
    headers: signed.headers,
    body: blobOf(body),
  });
  const response = await transport.sendSigned(request);
  if (!response.ok) throw await refusalOf(response, new URL(signed.url));
  return answerOf(await response.json(), objectOf, OBJECT);
}

function upload(target: FileTarget, route: "upload" | "uploadReplace") {
  return (
    path: string,
    body: StorageBody,
    options: UploadOptions = {},
  ): Promise<StorageObject> =>
    objectAnswer(target, {
      route,
      ...objectCall(target, path),
      headers: { ...writeHeaders(options), ...fileHeadersOf(options) },
      body: blobOf(body, options.contentType),
      idempotencyKey: options.idempotencyKey,
      signal: options.signal,
    });
}

interface Transfer {
  readonly route: "move" | "copy";
  readonly from: string;
  readonly to: string;
}

/** A move or copy's body: the destination bucket defaults to the source's. */
function transferred(
  target: FileTarget,
  transfer: Transfer,
  options: CopyOptions,
): Promise<StorageObject> {
  const body = {
    bucketId: target.bucket,
    sourceKey: transfer.from,
    destinationBucket: options.destinationBucket,
    destinationKey: transfer.to,
  };
  return objectAnswer(target, {
    route: transfer.route,
    ...jsonBody(body, writeHeaders(options)),
    idempotencyKey: options.idempotencyKey,
  });
}

function download(target: FileTarget) {
  return async (
    path: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<Blob> => {
    const response = await target.transport.send({
      route: "download",
      ...objectCall(target, path),
      signal: options.signal,
    });
    return response.blob();
  };
}

function list(target: FileTarget) {
  return async (
    options: ListOptions = {},
  ): Promise<StoragePage<StorageListEntry>> => {
    const { prefix, search, delimiter, limit, cursor } = options;
    const answer = await target.transport.json({
      route: "list",
      params: { bucket: target.bucket },
      query: { prefix, search, delimiter, limit, cursor },
    });
    return answerOf(answer, (value) => pageOf(value, listEntryOf), "a page");
  };
}

function remove(target: FileTarget) {
  return async (
    paths: readonly string[],
    options: StorageWriteOptions = {},
  ): Promise<readonly StorageObject[]> => {
    const answer = await target.transport.json({
      route: "removeMany",
      params: { bucket: target.bucket },
      ...jsonBody({ prefixes: paths }),
      idempotencyKey: options.idempotencyKey,
    });
    return answerOf(answer, deletedOf, "the files deleted");
  };
}

/** Writes and reads of one bucket's files. */
export function createFileCalls(target: FileTarget) {
  return {
    upload: upload(target, "upload"),
    /** Uploads over the file of the same name, or makes it. */
    update: upload(target, "uploadReplace"),
    download: download(target),
    info: (path: string): Promise<StorageObject> =>
      objectAnswer(target, { route: "info", ...objectCall(target, path) }),
    list: list(target),
    /** Renames a file, or moves it to `destinationBucket`; its bytes stay where they are. */
    move: (from: string, to: string, options: TransferOptions = {}) =>
      transferred(target, { route: "move", from, to }, options),
    copy: (from: string, to: string, options: CopyOptions = {}) =>
      transferred(target, { route: "copy", from, to }, options),
    /** Deletes the named files the caller may delete; answers those deleted. A name with no file is skipped. */
    remove: remove(target),
  };
}
