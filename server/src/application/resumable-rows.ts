import type { StoragePrincipalKind } from "../constants";
import { AppError } from "../errors";
import type { ObjectMetadata } from "./object-metadata";
import { ownerOf } from "./principal";
import type { StorageCall } from "./storage-call";

/** One resumable (TUS) upload begun and not yet written into `storage.objects`. */
export interface ResumableUpload {
  /** `<installation id>/<uuid>`, the TUS upload's id; never sent to a caller whole. */
  readonly byteKey: string;
  readonly bucketId: string;
  readonly bucketName: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  /** The caching and custom metadata the file is written with, as judged when the upload began. */
  readonly cacheControl: string | null;
  readonly userMetadata: ObjectMetadata | null;
  readonly upsert: boolean;
  /** Who made it: only the same key, of the same kind, for the same user reaches it again. */
  readonly keyId: string;
  readonly principalKind: StoragePrincipalKind;
  readonly ownerId: string | null;
  readonly expiresAt: Date;
}

export type ResumableUploadWrite = Omit<ResumableUpload, "bucketName">;

/** `storage.resumable_uploads`, read and written only as the server's own login. */
export interface ResumableUploadRows {
  insert(write: ResumableUploadWrite): Promise<void>;
  /** The upload, its row locked for this transaction when `lock`; `null` when there is none. */
  find(byteKey: string, lock: boolean): Promise<ResumableUpload | null>;
  delete(byteKey: string): Promise<void>;
  /** Drops at most `limit` rows past their life at `now`, and answers how many. */
  deleteStale(now: Date, limit: number): Promise<number>;
  countStale(now: Date): Promise<number>;
  /** Drops every row of the bucket past its life at `now`. */
  deleteStaleOfBucket(bucketId: string, now: Date): Promise<void>;
}

function isCallersOwn(upload: ResumableUpload, call: StorageCall): boolean {
  const { principal } = call;
  return (
    upload.keyId === principal.caller.keyId &&
    upload.principalKind === principal.kind &&
    upload.ownerId === ownerOf(principal)
  );
}

/** Only the caller who began it, with the same key and user, reaches an upload; anyone else is told it does not exist. */
export function refuseUnlessCreators(
  upload: ResumableUpload | null,
  call: StorageCall,
): ResumableUpload {
  if (upload === null || !isCallersOwn(upload, call)) {
    throw new AppError("storage_upload_session_not_found");
  }
  return upload;
}
