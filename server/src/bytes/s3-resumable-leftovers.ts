import {
  type _Object,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import {
  STORAGE_RESUMABLE_LEFTOVER_KINDS,
  type StorageResumableLeftoverKind,
} from "../constants";
import type {
  ByteListOptions,
  ByteListPage,
  ResumableLeftover,
} from "./byte-store";
import { requireListLimit } from "./byte-store-arguments";
import { isS3Error, S3_ERROR, s3FailureOf } from "./s3-byte-store-failures";
import { outagesOf } from "./s3-calls";
import type { S3Context } from "./s3-context";

/** Where `@tus/s3-store` keeps each leftover: `<key>.info`, `<key>.part` (2.1.0 `infoKey`, `partKey`). */
function suffixOf(kind: StorageResumableLeftoverKind): string {
  return `.${kind}`;
}

const UNKNOWN_TIME = new Date(0);

function leftoverOf(
  context: S3Context,
  object: _Object,
): ResumableLeftover | null {
  const path = object.Key ?? "";
  for (const kind of STORAGE_RESUMABLE_LEFTOVER_KINDS) {
    const suffix = suffixOf(kind);
    if (!path.endsWith(suffix)) continue;
    const key = context.keyOf(path.slice(0, -suffix.length));
    if (key === null) return null;
    return { key, kind, lastModified: object.LastModified ?? UNKNOWN_TIME };
  }
  return null;
}

/** Resumable leftovers, one ListObjectsV2 page at a time; its keys and other files are left out. */
export async function listResumableLeftovers(
  context: S3Context,
  installationId: string,
  { cursor, limit }: ByteListOptions,
): Promise<ByteListPage<ResumableLeftover>> {
  requireListLimit(limit);
  const command = new ListObjectsV2Command({
    Bucket: context.bucket,
    Prefix: context.folderPathOf(installationId),
    MaxKeys: limit,
    ContinuationToken: cursor ?? undefined,
  });
  const page = await outagesOf(() => context.client.send(command));
  const items: ResumableLeftover[] = [];
  for (const object of page.Contents ?? []) {
    const leftover = leftoverOf(context, object);
    if (leftover !== null) items.push(leftover);
  }
  const nextCursor = page.IsTruncated
    ? (page.NextContinuationToken ?? null)
    : null;
  return { items, nextCursor };
}

export async function deleteResumableLeftover(
  context: S3Context,
  leftover: ResumableLeftover,
): Promise<void> {
  const Key = `${context.pathOf(leftover.key)}${suffixOf(leftover.kind)}`;
  const command = new DeleteObjectCommand({ Bucket: context.bucket, Key });
  try {
    await context.client.send(command);
  } catch (error) {
    if (isS3Error(error, S3_ERROR.noSuchKey)) return;
    throw s3FailureOf(error);
  }
}
