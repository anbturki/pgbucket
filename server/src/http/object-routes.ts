import type { ObjectReads, ObjectTarget } from "../application/object-reads";
import type { ObjectUploads } from "../application/object-uploads";
import { isReplacing } from "../application/object-writes";
import type { RoutedCall, StorageRoute } from "../application/storage-routes";
import type { Bucket, StoredObject } from "../application/storage-tables";
import { HTTP_METHOD, STORAGE_API_SEGMENT } from "../constants";
import { downloadResponseOf } from "./download-response";
import type { ListPages } from "./list-pages";
import {
  objectHeadersOf,
  rangeAskedOf,
  uploadFieldsOf,
  upsertAskedOf,
  writeRuleOf,
} from "./object-headers";
import { listFiltersOf, listQueryOf, listScopeOf } from "./object-model";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";
import { answerResponse, json, storageCallOf } from "./storage-request";
import { listEntryView, objectView } from "./storage-views";

export interface ObjectRouteDeps {
  readonly uploads: ObjectUploads;
  readonly reads: ObjectReads;
  readonly pages: ListPages;
  /** A public bucket's files' `Cache-Control` max-age. */
  readonly publicCacheSeconds: number;
}

const OBJECT = `/${STORAGE_API_SEGMENT.object}`;
const TARGET = ":bucket/*name";

/** Where each object route sits; the words before `:bucket` are names no bucket may take (`STORAGE_RESERVED_BUCKET_NAMES`). */
const PATTERN = {
  object: `${OBJECT}/${TARGET}`,
  authenticated: `${OBJECT}/${STORAGE_API_SEGMENT.authenticated}/${TARGET}`,
  public: `${OBJECT}/${STORAGE_API_SEGMENT.public}/${TARGET}`,
  info: `${OBJECT}/${STORAGE_API_SEGMENT.info}/${TARGET}`,
  infoAuthenticated: `${OBJECT}/${STORAGE_API_SEGMENT.info}/${STORAGE_API_SEGMENT.authenticated}/${TARGET}`,
  infoPublic: `${OBJECT}/${STORAGE_API_SEGMENT.info}/${STORAGE_API_SEGMENT.public}/${TARGET}`,
  list: `${OBJECT}/${STORAGE_API_SEGMENT.list}/:bucket`,
} as const;

function targetOf(routed: RoutedCall, isPublic: boolean): ObjectTarget {
  return {
    bucketName: routed.params.bucket ?? "",
    objectName: routed.params.name ?? "",
    isPublic,
  };
}

function emptyBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({ start: (controller) => controller.close() });
}

function uploadRoute(
  deps: ObjectRouteDeps,
  method: string,
  upsert: boolean | null,
): StorageRoute {
  return {
    method,
    pattern: PATTERN.object,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.object);
      const { request } = routed;
      const rule = writeRuleOf(request, upsert ?? upsertAskedOf(request));
      const status = isReplacing(rule)
        ? STORAGE_HTTP_STATUS.ok
        : STORAGE_HTTP_STATUS.created;
      const target = targetOf(routed, false);
      const answer = await deps.uploads.upload(
        call,
        {
          bucketName: target.bucketName,
          objectName: target.objectName,
          rule,
          ...uploadFieldsOf(request),
          body: request.body ?? emptyBody(),
        },
        (object: StoredObject, bucket: Bucket) => ({
          status,
          body: objectView(object, bucket),
        }),
      );
      return answerResponse(answer);
    },
  };
}

function cacheSecondsOf(
  deps: ObjectRouteDeps,
  isPublic: boolean,
): number | null {
  return isPublic ? deps.publicCacheSeconds : null;
}

function downloadRoute(
  deps: ObjectRouteDeps,
  pattern: string,
  isPublic: boolean,
): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern,
    async handle(routed) {
      const call = storageCallOf(routed, pattern);
      const url = new URL(routed.request.url);
      const asked = rangeAskedOf(routed.request.headers.get("range"));
      const download = await deps.reads.download(
        call,
        targetOf(routed, isPublic),
        asked,
      );
      return downloadResponseOf(download, {
        query: url.searchParams,
        publicCacheSeconds: cacheSecondsOf(deps, isPublic),
      });
    },
  };
}

/** `HEAD`: a download's headers from the row alone, no byte read. */
function headRoute(
  deps: ObjectRouteDeps,
  pattern: string,
  isPublic: boolean,
): StorageRoute {
  return {
    method: HTTP_METHOD.head,
    pattern,
    async handle(routed) {
      const call = storageCallOf(routed, pattern);
      const { object } = await deps.reads.info(
        call,
        targetOf(routed, isPublic),
      );
      const headers = objectHeadersOf(object, {
        query: new URL(routed.request.url).searchParams,
        publicCacheSeconds: cacheSecondsOf(deps, isPublic),
      });
      headers.set("content-length", String(object.size));
      return new Response(null, { headers });
    },
  };
}

function infoRoute(
  deps: ObjectRouteDeps,
  pattern: string,
  isPublic: boolean,
): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern,
    async handle(routed) {
      const call = storageCallOf(routed, pattern);
      const { object, bucket } = await deps.reads.info(
        call,
        targetOf(routed, isPublic),
      );
      return json(STORAGE_HTTP_STATUS.ok, objectView(object, bucket));
    },
  };
}

function listRoute(deps: ObjectRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern: PATTERN.list,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.list);
      const query = new URL(routed.request.url).searchParams;
      const filters = listFiltersOf(query);
      const scope = listScopeOf(call.path, filters);
      const page = deps.pages.pageOf(query, scope);
      const bucketName = routed.params.bucket ?? "";
      const { bucket, entries } = await deps.reads.list(
        call,
        bucketName,
        listQueryOf(filters, page.after, page.limit + 1),
      );
      return json(
        STORAGE_HTTP_STATUS.ok,
        deps.pages.envelopeOf(entries, page, {
          scope,
          view: (entry) => listEntryView(entry, bucket),
          positionOf: (entry) => entry.name,
        }),
      );
    },
  };
}

/** Each way to one file's bytes, headers and facts: under its policies, or through the public path. */
function readRoutes(deps: ObjectRouteDeps): readonly StorageRoute[] {
  const ways = [
    { pattern: PATTERN.public, info: PATTERN.infoPublic, isPublic: true },
    {
      pattern: PATTERN.authenticated,
      info: PATTERN.infoAuthenticated,
      isPublic: false,
    },
  ];
  return ways.flatMap((way) => {
    const routes = [
      downloadRoute(deps, way.pattern, way.isPublic),
      headRoute(deps, way.pattern, way.isPublic),
      infoRoute(deps, way.info, way.isPublic),
    ];
    if (!way.isPublic) return routes;
    return routes.map((route) => ({ ...route, keyless: true }));
  });
}

/** Objects under `/storage/v1/object`: supabase/storage's paths, most specific first. */
export function createObjectRoutes(
  deps: ObjectRouteDeps,
): readonly StorageRoute[] {
  return [
    listRoute(deps),
    ...readRoutes(deps),
    infoRoute(deps, PATTERN.info, false),
    uploadRoute(deps, HTTP_METHOD.post, null),
    uploadRoute(deps, HTTP_METHOD.put, true),
    downloadRoute(deps, PATTERN.object, false),
    headRoute(deps, PATTERN.object, false),
  ];
}
