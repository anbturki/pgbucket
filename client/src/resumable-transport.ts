import type { StorageFileFields } from "./storage-file-fields";
import type { StorageObject } from "./storage-types";

/** The file a resumable upload writes, with the caching and metadata it is stored with. */
export interface ResumableTarget extends StorageFileFields {
  readonly bucket: string;
  readonly path: string;
  readonly file: Blob;
  readonly contentType: string | undefined;
  readonly upsert: boolean;
}

/** One chunk of the file: bytes `start` up to, not including, `end`. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** One open upload on the server: the chunks it takes, which it holds, and how to send, finish or drop it. */
export interface ResumableSession {
  readonly chunks: readonly ByteRange[];
  /** How many chunks may be in flight at once; 1 for a transport that takes them in order. */
  readonly maxConcurrency: number;
  /** The indexes of the chunks the server already holds. */
  landed(signal: AbortSignal): Promise<ReadonlySet<number>>;
  /** Called before a run of sends with the chunks about to go, so a transport can get ready for them in one call. */
  prepare(indexes: readonly number[], signal: AbortSignal): Promise<void>;
  send(index: number, bytes: Blob, signal: AbortSignal): Promise<void>;
  finish(signal: AbortSignal): Promise<StorageObject>;
  abort(): Promise<void>;
}

/** How a resumable upload reaches the server; another protocol is one more implementation of this. */
export interface ResumableTransport {
  open(target: ResumableTarget, signal: AbortSignal): Promise<ResumableSession>;
}
