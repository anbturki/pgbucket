import type { BucketUseCases } from "../application/bucket-use-cases";
import type { StorageRoute } from "../application/storage-routes";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
} from "../constants";
import { BucketModel, bucketInputOf, bucketNameOf } from "./bucket-model";
import { type KeyedMutationDeps, keyedMutation } from "./keyed-mutation";
import type { ListPages } from "./list-pages";
import { emptyPageOf, emptyView } from "./object-model";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";
import { json, jsonBodyOf, storageCallOf } from "./storage-request";
import { bucketView } from "./storage-views";

export interface BucketRouteDeps extends KeyedMutationDeps {
  readonly buckets: BucketUseCases;
  readonly pages: ListPages;
}

const GET = HTTP_METHOD.get;
const POST = HTTP_METHOD.post;
const PUT = HTTP_METHOD.put;
const DELETE = HTTP_METHOD.delete;

const PATTERN = {
  buckets: `/${STORAGE_API_SEGMENT.bucket}`,
  bucket: `/${STORAGE_API_SEGMENT.bucket}/:name`,
  empty: `/${STORAGE_API_SEGMENT.bucket}/:name/${STORAGE_API_SEGMENT.empty}`,
} as const;

function createRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: POST,
    pattern: PATTERN.buckets,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, BucketModel.create);
      return keyedMutation(deps, routed, PATTERN.buckets, {
        operation: STORAGE_OPERATION.bucketCreate,
        body,
        run: async (tx, call) => {
          const input = bucketInputOf(body);
          const bucket = await deps.buckets.create(tx, call, {
            name: body.name,
            input,
          });
          return {
            status: STORAGE_HTTP_STATUS.created,
            body: bucketView(bucket),
          };
        },
      });
    },
  };
}

function listRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: GET,
    pattern: PATTERN.buckets,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.buckets);
      const query = new URL(routed.request.url).searchParams;
      const page = deps.pages.pageOf(query, call.path);
      const rows = await deps.buckets.list(call, {
        after: page.after,
        limit: page.limit + 1,
      });
      const envelope = deps.pages.envelopeOf(rows, page, {
        scope: call.path,
        view: bucketView,
        positionOf: (bucket) => bucket.id,
      });
      return json(STORAGE_HTTP_STATUS.ok, envelope);
    },
  };
}

function getRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: GET,
    pattern: PATTERN.bucket,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.bucket);
      const bucket = await deps.buckets.get(call, bucketNameOf(routed));
      return json(STORAGE_HTTP_STATUS.ok, bucketView(bucket));
    },
  };
}

function updateRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: PUT,
    pattern: PATTERN.bucket,
    async handle(routed) {
      const name = bucketNameOf(routed);
      const body = await jsonBodyOf(routed.request, BucketModel.update);
      return keyedMutation(deps, routed, PATTERN.bucket, {
        operation: STORAGE_OPERATION.bucketUpdate,
        body,
        run: async (tx, call) => {
          const input = bucketInputOf(body);
          const bucket = await deps.buckets.update(tx, call, { name, input });
          return { status: STORAGE_HTTP_STATUS.ok, body: bucketView(bucket) };
        },
      });
    },
  };
}

function removeRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: DELETE,
    pattern: PATTERN.bucket,
    handle: (routed) =>
      keyedMutation(deps, routed, PATTERN.bucket, {
        operation: STORAGE_OPERATION.bucketDelete,
        body: null,
        run: async (tx) => {
          await deps.buckets.remove(tx, bucketNameOf(routed));
          return { status: STORAGE_HTTP_STATUS.noContent, body: null };
        },
      }),
  };
}

/** `POST /bucket/:name/empty?prefix&limit&cursor`: one bounded page, resumed from its `nextCursor` until that is `null`. */
function emptyRoute(deps: BucketRouteDeps): StorageRoute {
  return {
    method: POST,
    pattern: PATTERN.empty,
    async handle(routed) {
      const name = bucketNameOf(routed);
      const url = new URL(routed.request.url);
      const asked = emptyPageOf(deps.pages, url.searchParams, url.pathname);
      return keyedMutation(deps, routed, PATTERN.empty, {
        operation: STORAGE_OPERATION.bucketEmpty,
        body: asked.fingerprint,
        run: async (tx) => {
          const page = { name, page: asked.page };
          const emptied = await deps.buckets.empty(tx, page);
          const body = emptyView(deps.pages, asked, emptied);
          return { status: STORAGE_HTTP_STATUS.ok, body };
        },
      });
    },
  };
}

/** Buckets under `/storage/v1/bucket`: supabase/storage's paths and field names. */
export function createBucketRoutes(
  deps: BucketRouteDeps,
): readonly StorageRoute[] {
  return [
    createRoute(deps),
    listRoute(deps),
    getRoute(deps),
    updateRoute(deps),
    removeRoute(deps),
    emptyRoute(deps),
  ];
}
