// `write` and `concatStreams` follow supabase/storage's S3Store workaround
// (src/storage/protocols/tus/s3-store.ts, commit be3cecb4), Apache License 2.0;
// changed: see NOTICE.
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { finished, PassThrough, pipeline, type Readable } from "node:stream";
import { promisify } from "node:util";
import { S3Store } from "@tus/s3-store";

const pipelined = promisify(pipeline);

/**
 * `head` then `tail` as one stream. Unlike the `multistream` package
 * `@tus/s3-store` 2.1.0 joins them with, `finished` also reports a tail that
 * failed before anyone read it, so a request dropped while the tail part was
 * fetched fails the write instead of holding it, and its lock, forever.
 */
function concatStreams(head: Readable, tail: Readable): Readable {
  const out = new PassThrough();
  const fail = (error: Error) => {
    out.destroy(error);
    head.destroy(error);
    tail.destroy(error);
  };
  finished(tail, (error) => {
    if (error) fail(error);
  });
  pipelined(head, out, { end: false })
    .then(() => pipelined(tail, out))
    .catch(fail);
  return out;
}

/** `@tus/s3-store`'s `S3Store` with `write` joining a held tail part safely (reproduced: a PATCH whose body fails after a short write never answered). */
type MetadataOf = Awaited<ReturnType<S3Store["getMetadata"]>>;
type TailPart = NonNullable<
  Awaited<ReturnType<S3Store["downloadIncompletePart"]>>
>;

interface PartsWrite {
  readonly metadata: MetadataOf;
  readonly lastPart: number;
  readonly offset: number;
}

export class TusS3Store extends S3Store {
  override async write(
    source: Readable,
    id: string,
    offset: number,
  ): Promise<number> {
    const metadata = await this.getMetadata(id);
    const parts = await this.retrieveParts(id);
    const lastPart = parts.at(-1)?.PartNumber ?? 0;
    const tail = await this.downloadIncompletePart(id);
    const write = { metadata, lastPart, offset };
    const newOffset =
      tail === undefined
        ? await this.writeParts(source, write)
        : await this.writeAfterTail(source, tail, write);
    if (metadata.file.size === newOffset) {
      await this.finishMultipartUpload(metadata, await this.retrieveParts(id));
      await this.completeMetadata(metadata.file);
      await this.clearCache(id);
    }
    return newOffset;
  }

  /** The new offset once `source` is sent as parts after `lastPart`. */
  private async writeParts(
    source: Readable,
    { metadata, lastPart, offset }: PartsWrite,
  ): Promise<number> {
    const nextPart = lastPart + 1;
    return (
      offset + (await this.uploadParts(metadata, source, nextPart, offset))
    );
  }

  /**
   * The held tail part sent first, then the request's bytes. A request that
   * fails before a part lands puts the tail back, so the offset already
   * answered stays (upstream drops it, and the client must send it again).
   */
  private async writeAfterTail(
    source: Readable,
    tail: TailPart,
    { metadata, lastPart, offset }: PartsWrite,
  ): Promise<number> {
    const id = metadata.file.id;
    try {
      await this.deleteIncompletePart(id);
      const tailReader = tail.createReader({ cleanUpOnEnd: false });
      const joined = concatStreams(tailReader, source);
      const start = offset - tail.size;
      return await this.writeParts(joined, {
        metadata,
        lastPart,
        offset: start,
      });
    } catch (error) {
      const parts = await this.retrieveParts(id);
      const isUntouched = (parts.at(-1)?.PartNumber ?? 0) === lastPart;
      if (isUntouched) {
        await this.uploadIncompletePart(id, createReadStream(tail.path));
      }
      throw error;
    } finally {
      await rm(tail.path, { force: true });
    }
  }
}
