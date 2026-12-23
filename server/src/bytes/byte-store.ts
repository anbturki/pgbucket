import type { DataStore } from "@tus/utils";
import type {
  HttpMethod,
  StorageByteStoreCapability,
  StorageResumableLeftoverKind,
} from "../constants";
import type { Adapter } from "./adapter-health";

/** S3's multipart part numbers run 1 to 10,000 (AWS, "Amazon S3 multipart upload limits"); R2 keeps the same bound. */
export const MAX_MULTIPART_PART_NUMBER = 10_000;

/** The smallest part but the last that S3 and R2 accept at completion (AWS, "Amazon S3 multipart upload limits"). */
export const MIN_MULTIPART_PART_SIZE_BYTES = 5 * 1024 * 1024;

/** SigV4's longest presign, seven days (`MAX_PRESIGNED_TTL` in `@smithy/signature-v4`). */
export const MAX_PRESIGN_EXPIRY_SECONDS = 7 * 24 * 60 * 60;

export interface ByteObject {
  readonly sizeBytes: number;
  readonly contentType: string;
  /** Changes whenever the bytes do; opaque, compare only for equality. */
  readonly etag: string;
}

/** `length` bytes from `offset`; a range running past the end is cut at it, as HTTP ranges are. */
export interface ByteRange {
  readonly offset: number;
  readonly length: number;
}

export interface ByteObjectRead {
  /** The whole object's facts, whatever the range. */
  readonly object: ByteObject;
  /** The bytes served: the whole object, or the range cut at the object's end. */
  readonly served: ByteRange;
  readonly body: ReadableStream<Uint8Array>;
}

export interface PutOptions {
  /** The body must hold exactly this many bytes, or nothing is kept. */
  readonly sizeBytes: number;
  readonly contentType: string;
  /** Refuse with `ByteKeyTakenError` when the key holds bytes; needs `conditional_writes`. */
  readonly onlyIfAbsent?: boolean;
}

/** A request a client sends itself: the method, the URL and every header the signature covers. */
export interface PresignedRequest {
  readonly method: HttpMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface PresignOptions {
  /** 1 to `MAX_PRESIGN_EXPIRY_SECONDS`. */
  readonly expiresInSeconds: number;
}

/** The upload is refused unless it carries exactly this size and type. */
export interface PresignPutOptions extends PresignOptions {
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface PresignPartOptions extends PresignOptions {
  readonly sizeBytes: number;
}

export interface MultipartUpload {
  /** Opaque; valid only with the key it was created for. */
  readonly uploadId: string;
}

export interface UploadedPart {
  readonly partNumber: number;
  readonly etag: string;
  readonly sizeBytes: number;
}

export type CompletedPart = Pick<UploadedPart, "partNumber" | "etag">;

/** Names the multipart upload a part call belongs to. */
export interface MultipartTarget {
  readonly key: string;
  readonly uploadId: string;
}

export interface PartTarget extends MultipartTarget {
  /** 1 to `MAX_MULTIPART_PART_NUMBER`. */
  readonly partNumber: number;
}

/** The most items one listing page holds: S3's `MaxKeys` and `MaxUploads` ceiling (AWS, ListObjectsV2 and ListMultipartUploads). */
export const MAX_BYTE_LIST_LIMIT = 1_000;

/** One key that holds bytes. */
export interface ListedByteKey {
  readonly key: string;
  readonly sizeBytes: number;
  /** When the store last wrote the key: a key is written once, so when its bytes arrived. */
  readonly lastModified: Date;
}

/** A multipart upload begun and neither completed nor aborted. */
export interface OpenMultipartUpload extends MultipartTarget {
  readonly initiatedAt: Date;
}

export interface ByteListOptions {
  /** `null` for the first page, else the `nextCursor` of the page before. */
  readonly cursor: string | null;
  /** 1 to `MAX_BYTE_LIST_LIMIT`; a page may hold fewer. */
  readonly limit: number;
}

/** One page of a listing; only `nextCursor: null` ends it. */
export interface ByteListPage<Item> {
  readonly items: readonly Item[];
  /** Opaque: valid only for the same listing. */
  readonly nextCursor: string | null;
}

export interface ResumableStoreOptions {
  /** Every part but the last holds exactly this many bytes, `MIN_MULTIPART_PART_SIZE_BYTES` or more. */
  readonly partSizeBytes: number;
}

/** A file a resumable upload keeps beside its key (`<key>.info`, `<key>.part`). */
export interface ResumableLeftover {
  readonly key: string;
  readonly kind: StorageResumableLeftoverKind;
  readonly lastModified: Date;
}

/** Resumable uploads (TUS 1.0.0), present when `capabilities` holds `tus_data_store`. `dataStore()` answers the TUS library's own store contract (`@tus/utils` `DataStore`), no store vendor's: it offers creation, creation with upload, termination and expiration, never a deferred length, and keeps no expiry of its own, which the caller holds. */
export interface ResumableUploads {
  dataStore(options: ResumableStoreOptions): DataStore;
  /** Every leftover, in the store's order. */
  listLeftovers(
    installationId: string,
    options: ByteListOptions,
  ): Promise<ByteListPage<ResumableLeftover>>;
  /** Idempotent: a leftover already gone resolves. */
  deleteLeftover(leftover: ResumableLeftover): Promise<void>;
}

/** Where object bytes are kept. Every key follows `requireByteKey` (`<installation id>/<uuid>`) and is checked before anything is read or written. Bytes are immutable by convention: the server writes a new key for new bytes and never overwrites one a copied object may share. */
export interface ByteStore extends Adapter<StorageByteStoreCapability> {
  /** Present exactly when `capabilities` holds `tus_data_store`. */
  readonly resumable?: ResumableUploads;
  /** Kept only once the whole body arrived with its declared size; a failed put leaves the key as it was. */
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions,
  ): Promise<ByteObject>;
  /** `null` for a key that holds nothing. */
  get(key: string, range?: ByteRange): Promise<ByteObjectRead | null>;
  head(key: string): Promise<ByteObject | null>;
  /** Idempotent: deleting a key that holds nothing resolves. */
  delete(key: string): Promise<void>;
  /** `null` when `fromKey` holds nothing; `toKey` then stays as it was. */
  copy(fromKey: string, toKey: string): Promise<ByteObject | null>;
  presignGet(key: string, options: PresignOptions): Promise<PresignedRequest>;
  presignPut(
    key: string,
    options: PresignPutOptions,
  ): Promise<PresignedRequest>;
  createMultipart(
    key: string,
    options: { readonly contentType: string },
  ): Promise<MultipartUpload>;
  presignPart(
    part: PartTarget,
    options: PresignPartOptions,
  ): Promise<PresignedRequest>;
  uploadPart(
    part: PartTarget,
    body: ReadableStream<Uint8Array>,
    options: { readonly sizeBytes: number },
  ): Promise<UploadedPart>;
  /** The parts landed so far, by part number: how a client resumes. */
  listParts(upload: MultipartTarget): Promise<readonly UploadedPart[]>;
  completeMultipart(
    upload: MultipartTarget,
    parts: readonly CompletedPart[],
  ): Promise<ByteObject>;
  /** Idempotent: aborting an upload that is gone resolves. */
  abortMultipart(upload: MultipartTarget): Promise<void>;
  /** Every key that follows the key grammar, in the store's order. */
  listKeys(
    installationId: string,
    options: ByteListOptions,
  ): Promise<ByteListPage<ListedByteKey>>;
  /** Every open multipart upload of a key: what a sweep aborts once it is older than any session may live. */
  listMultipartUploads(
    installationId: string,
    options: ByteListOptions,
  ): Promise<ByteListPage<OpenMultipartUpload>>;
}
