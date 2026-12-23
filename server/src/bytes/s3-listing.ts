import {
  type _Object,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  type MultipartUpload,
} from "@aws-sdk/client-s3";
import type {
  ByteListOptions,
  ByteListPage,
  ListedByteKey,
  OpenMultipartUpload,
} from "./byte-store";
import { requireListLimit } from "./byte-store-arguments";
import { outagesOf } from "./s3-calls";
import type { S3Context } from "./s3-context";

/** S3 omits a field it has no value for; a listed object or upload always has these, so a missing one reads as the epoch, the oldest. */
const UNKNOWN_TIME = new Date(0);

function listedKeyOf(
  context: S3Context,
  object: _Object,
): ListedByteKey | null {
  const key = context.keyOf(object.Key ?? "");
  if (key === null) return null;
  return {
    key,
    sizeBytes: object.Size ?? 0,
    lastModified: object.LastModified ?? UNKNOWN_TIME,
  };
}

/** Every key, one ListObjectsV2 page at a time; a stored path outside the key grammar (another tool's file) is left out. */
export async function listKeys(
  context: S3Context,
  installationId: string,
  { cursor, limit }: ByteListOptions,
): Promise<ByteListPage<ListedByteKey>> {
  requireListLimit(limit);
  const command = new ListObjectsV2Command({
    Bucket: context.bucket,
    Prefix: context.folderPathOf(installationId),
    MaxKeys: limit,
    ContinuationToken: cursor ?? undefined,
  });
  const page = await outagesOf(() => context.client.send(command));
  const items: ListedByteKey[] = [];
  for (const object of page.Contents ?? []) {
    const listed = listedKeyOf(context, object);
    if (listed !== null) items.push(listed);
  }
  const nextCursor = page.IsTruncated
    ? (page.NextContinuationToken ?? null)
    : null;
  return { items, nextCursor };
}

/** ListMultipartUploads pages by two markers, so the cursor carries both. */
function cursorOf(keyMarker: string, uploadIdMarker: string): string {
  return JSON.stringify([keyMarker, uploadIdMarker]);
}

function markersOf(cursor: string | null) {
  if (cursor === null)
    return { KeyMarker: undefined, UploadIdMarker: undefined };
  const markers: unknown = JSON.parse(cursor);
  const isPair =
    Array.isArray(markers) &&
    markers.length === 2 &&
    markers.every((marker) => typeof marker === "string");
  if (!isPair) throw new RangeError("cursor is not one this listing gave");
  const [KeyMarker, UploadIdMarker] = markers;
  return { KeyMarker, UploadIdMarker };
}

function openUploadOf(
  context: S3Context,
  upload: MultipartUpload,
): OpenMultipartUpload | null {
  const key = context.keyOf(upload.Key ?? "");
  const uploadId = upload.UploadId ?? "";
  if (key === null || uploadId === "") return null;
  return { key, uploadId, initiatedAt: upload.Initiated ?? UNKNOWN_TIME };
}

export async function listMultipartUploads(
  context: S3Context,
  installationId: string,
  { cursor, limit }: ByteListOptions,
): Promise<ByteListPage<OpenMultipartUpload>> {
  requireListLimit(limit);
  const command = new ListMultipartUploadsCommand({
    Bucket: context.bucket,
    Prefix: context.folderPathOf(installationId),
    MaxUploads: limit,
    ...markersOf(cursor),
  });
  const page = await outagesOf(() => context.client.send(command));
  const items: OpenMultipartUpload[] = [];
  for (const upload of page.Uploads ?? []) {
    const open = openUploadOf(context, upload);
    if (open !== null) items.push(open);
  }
  const isLastPage = !page.IsTruncated;
  if (isLastPage) return { items, nextCursor: null };
  const nextCursor = cursorOf(
    page.NextKeyMarker ?? "",
    page.NextUploadIdMarker ?? "",
  );
  return { items, nextCursor };
}
