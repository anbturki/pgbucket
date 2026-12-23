import {
  type CompletedPart,
  MAX_MULTIPART_PART_NUMBER,
  type MultipartTarget,
  type UploadedPart,
} from "../bytes/byte-store";
import type { StoragePrincipalKind, StorageSettings } from "../constants";
import { AppError } from "../errors";
import type { ObjectMetadata } from "./object-metadata";
import { isService, ownerOf, type StoragePrincipal } from "./principal";
import type { StorageCall } from "./storage-call";

/** One multipart upload session: the file it will write, and the byte store's upload behind it. */
export interface UploadSession {
  readonly id: string;
  readonly bucketId: string;
  readonly bucketName: string;
  readonly name: string;
  /** `<installation id>/<uuid>`: never sent to a caller. */
  readonly byteKey: string;
  /** The byte store's upload id: never sent to a caller. */
  readonly multipartId: string;
  /** Every part but the last holds exactly this many bytes (R2's equal part sizes). */
  readonly partSizeBytes: number;
  readonly sizeBytes: number;
  readonly ownerId: string | null;
  /** The key that opened it and who it ran as; with no owner, only that same key reaches it again. */
  readonly keyId: string;
  readonly principalKind: StoragePrincipalKind;
  readonly mimeType: string;
  /** The caching and custom metadata the file is written with, as judged when the session was opened. */
  readonly cacheControl: string | null;
  readonly userMetadata: ObjectMetadata | null;
  /** Whether completing may replace a file of the same name. */
  readonly upsert: boolean;
  readonly expiresAt: Date;
}

export type UploadSessionWrite = Omit<UploadSession, "id" | "bucketName">;

/** `storage.upload_sessions`, read and written only as the server's own login. */
export interface UploadSessionRows {
  insert(write: UploadSessionWrite): Promise<string>;
  /** The session, its row locked for this transaction when `lock`; `null` when there is none. */
  find(id: string, lock: boolean): Promise<UploadSession | null>;
  delete(id: string): Promise<void>;
  /** At most `limit` rows past their life at `now`, locked, skipping rows another transaction holds. */
  takeStale(now: Date, limit: number): Promise<readonly UploadSession[]>;
  countStale(now: Date): Promise<number>;
  /** Drops every row of the bucket past its life at `now`; the byte sweep aborts the uploads behind them once no row names them. */
  deleteStaleOfBucket(bucketId: string, now: Date): Promise<void>;
}

export function targetOf(session: UploadSession): MultipartTarget {
  return { key: session.byteKey, uploadId: session.multipartId };
}

/** The settings' part size, raised when the file would need more parts than the byte store takes (AWS SDK `lib-storage` sizes its parts the same way). */
export function sessionPartSizeOf(
  settings: StorageSettings,
  sizeBytes: number,
): number {
  const fewestFitting = Math.ceil(sizeBytes / MAX_MULTIPART_PART_NUMBER);
  return Math.max(settings.multipartPartSizeBytes, fewestFitting);
}

export function partCountOf(session: UploadSession): number {
  return Math.ceil(session.sizeBytes / session.partSizeBytes);
}

/** The bytes part `partNumber` holds: the part size, the last part what is left. */
export function partSizeOf(session: UploadSession, partNumber: number): number {
  const count = partCountOf(session);
  if (partNumber < 1 || partNumber > count) {
    throw new AppError("storage_upload_part_out_of_range");
  }
  if (partNumber < count) return session.partSizeBytes;
  return session.sizeBytes - session.partSizeBytes * (count - 1);
}

function isOpenersKey(
  session: UploadSession,
  principal: StoragePrincipal,
): boolean {
  return (
    ownerOf(principal) === null &&
    session.keyId === principal.caller.keyId &&
    session.principalKind === principal.kind
  );
}

function isCallersOwn(session: UploadSession, call: StorageCall): boolean {
  const { principal } = call;
  if (isService(principal)) return true;
  if (session.ownerId !== null) return session.ownerId === ownerOf(principal);
  return isOpenersKey(session, principal);
}

/** Only the user who opened it, or with no user the key that opened it, reaches a session; a secret key reaches any. */
export function refuseUnlessCallers(
  session: UploadSession | null,
  call: StorageCall,
): UploadSession {
  if (session === null || !isCallersOwn(session, call)) {
    throw new AppError("storage_upload_session_not_found");
  }
  return session;
}

/** A session past its life takes no more parts and writes no file. */
export function refuseUnlessOpen(
  session: UploadSession,
  now: Date,
): UploadSession {
  if (session.expiresAt <= now) {
    throw new AppError("storage_upload_session_expired");
  }
  return session;
}

/** Every part landed, each of its size, so the byte store is asked to join exactly the file declared. */
export function completedPartsOf(
  session: UploadSession,
  landed: readonly UploadedPart[],
): readonly CompletedPart[] {
  const count = partCountOf(session);
  const isWhole =
    landed.length === count &&
    landed.every(
      (part, at) =>
        part.partNumber === at + 1 &&
        part.sizeBytes === partSizeOf(session, part.partNumber),
    );
  if (!isWhole) throw new AppError("storage_upload_incomplete");
  return landed.map(({ partNumber, etag }) => ({ partNumber, etag }));
}
