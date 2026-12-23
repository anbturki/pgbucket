import type { ObjectDownload } from "../application/object-reads";
import { objectHeadersOf } from "./object-headers";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";

/** A download's answer: its bytes, the whole file or the one range asked (206 with `Content-Range`, RFC 9110 section 14.4). */
export function downloadResponseOf(
  download: ObjectDownload,
  options: {
    readonly query: URLSearchParams;
    readonly publicCacheSeconds: number | null;
  },
): Response {
  const headers = objectHeadersOf(download.object, options);
  const { served, object } = download.read;
  headers.set("content-length", String(served.length));
  if (!download.isPartial) return new Response(download.read.body, { headers });
  const end = served.offset + served.length - 1;
  headers.set(
    "content-range",
    `bytes ${served.offset}-${end}/${object.sizeBytes}`,
  );
  return new Response(download.read.body, {
    status: STORAGE_HTTP_STATUS.partialContent,
    headers,
  });
}
