import type { Readable } from "node:stream";
import type { MetadataValue } from "@tus/s3-store";
import { DataStore, ERRORS, type KvStore, Upload } from "@tus/utils";
import { MIN_MULTIPART_PART_SIZE_BYTES } from "./byte-store";
import { isS3Error, S3_ERROR } from "./s3-byte-store-failures";
import type { S3Context } from "./s3-context";
import { TusS3Store } from "./s3-tus-store";

/** What the store offers; never `creation-defer-length`, so every upload names its whole size before its first byte, where the limits judge it. */
const OFFERED_EXTENSIONS = [
  "creation",
  "creation-with-upload",
  "termination",
  "expiration",
];

/**
 * `@tus/s3-store` keeps every upload's metadata in process memory until it
 * finishes (`MemoryKvStore`), so one given up stays for the process's life
 * and another replica's change is never seen; this reads `<key>.info` each
 * time instead.
 */
const NO_CACHE: KvStore<MetadataValue> = {
  get: async () => undefined,
  set: async () => {},
  delete: async () => {},
};

/** A finished upload's last write asked again (its answer was lost): the bytes are joined, so it answers their end. */
async function finishedAt(
  store: TusS3Store,
  path: string,
  offset: number,
): Promise<number | null> {
  const current = await store.getUpload(path).catch(() => null);
  const isFinished =
    current !== null &&
    current.offset === current.size &&
    offset === current.size;
  return isFinished ? offset : null;
}

/**
 * `@tus/s3-store` behind byte keys: each id is a byte key, kept under the
 * store's prefix (`S3Context.pathOf`, which refuses anything outside the key
 * grammar), and answered back by the key it was asked by.
 */
class KeyedS3DataStore extends DataStore {
  constructor(
    private readonly store: TusS3Store,
    private readonly pathOf: (key: string) => string,
  ) {
    super();
    this.extensions = [...OFFERED_EXTENSIONS];
  }

  override async create(upload: Upload): Promise<Upload> {
    const stored = new Upload({
      id: this.pathOf(upload.id),
      size: upload.size,
      offset: upload.offset,
      metadata: upload.metadata,
    });
    await this.store.create(stored);
    upload.creation_date = stored.creation_date;
    return upload;
  }

  override async write(
    source: Readable,
    id: string,
    offset: number,
  ): Promise<number> {
    const path = this.pathOf(id);
    try {
      return await this.store.write(source, path, offset);
    } catch (error) {
      if (!isS3Error(error, S3_ERROR.noSuchUpload)) throw error;
      const finished = await finishedAt(this.store, path, offset);
      if (finished === null) throw error;
      return finished;
    }
  }

  override async getUpload(id: string): Promise<Upload> {
    const found = await this.store.getUpload(this.pathOf(id));
    return new Upload({
      id,
      size: found.size,
      offset: found.offset,
      metadata: found.metadata,
      creation_date: found.creation_date,
    });
  }

  override remove(id: string): Promise<void> {
    return this.store.remove(this.pathOf(id));
  }

  override declareUploadLength(): Promise<void> {
    throw ERRORS.UNSUPPORTED_CREATION_DEFER_LENGTH_EXTENSION;
  }
}

/**
 * A TUS data store on the `s3` kind's own bucket and client settings. Every
 * part but the last is `partSizeBytes` (`minPartSize` too, so a write that
 * ends mid-part keeps its tail in `<key>.part` instead of sending a short
 * part R2 refuses at completion); no object tags (R2 has none, and the sweep,
 * not a lifecycle rule, frees what is left); no expiry of its own.
 */
export function resumableDataStoreOf(
  context: S3Context,
  partSizeBytes: number,
): DataStore {
  if (partSizeBytes < MIN_MULTIPART_PART_SIZE_BYTES) {
    throw new RangeError(
      `partSizeBytes must be at least ${MIN_MULTIPART_PART_SIZE_BYTES}`,
    );
  }
  const store = new TusS3Store({
    partSize: partSizeBytes,
    minPartSize: partSizeBytes,
    useTags: false,
    cache: NO_CACHE,
    s3ClientConfig: { ...context.clientConfig, bucket: context.bucket },
  });
  return new KeyedS3DataStore(store, (key) => context.pathOf(key));
}
