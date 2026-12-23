import type {
  ChangedObject,
  DeletedObjects,
  ObjectChanges,
  ObjectTransfer,
} from "../application/object-changes";
import type { StorageRoute } from "../application/storage-routes";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
} from "../constants";
import { type KeyedMutationDeps, keyedMutation } from "./keyed-mutation";
import { upsertAskedOf, writeRuleOf } from "./object-headers";
import { ObjectModel, type TransferBody } from "./object-model";
import { jsonBodyOf } from "./storage-request";
import { objectView } from "./storage-views";

export interface ObjectChangeRouteDeps extends KeyedMutationDeps {
  readonly changes: ObjectChanges;
}

const STATUS = { ok: 200, noContent: 204 } as const;
const OBJECT = `/${STORAGE_API_SEGMENT.object}`;

/** `move` and `copy` sit where a bucket name would; a POST upload needs a file name after the bucket, so the two never meet. */
const PATTERN = {
  move: `${OBJECT}/${STORAGE_API_SEGMENT.move}`,
  copy: `${OBJECT}/${STORAGE_API_SEGMENT.copy}`,
  bucket: `${OBJECT}/:bucket`,
  object: `${OBJECT}/:bucket/*name`,
} as const;

/** supabase/storage's body: the destination bucket defaults to the source's. */
function transferOf(body: TransferBody): ObjectTransfer {
  return {
    bucketName: body.bucketId,
    sourceName: body.sourceKey,
    destinationBucketName: body.destinationBucket ?? body.bucketId,
    destinationName: body.destinationKey,
  };
}

function changedAnswer(changed: ChangedObject) {
  return {
    status: STATUS.ok,
    body: objectView(changed.object, changed.bucket),
  };
}

function deletedAnswer(removed: DeletedObjects) {
  const deleted = removed.deleted.map((object) =>
    objectView(object, removed.bucket),
  );
  return { status: STATUS.ok, body: { deleted } };
}

/** `POST /object/move`: the row renamed or moved to another bucket, its bytes where they were. */
function moveRoute(deps: ObjectChangeRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.move,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, ObjectModel.transfer);
      return keyedMutation(deps, routed, PATTERN.move, {
        operation: STORAGE_OPERATION.objectMove,
        body,
        run: async (tx, call) =>
          changedAnswer(await deps.changes.move(tx, call, transferOf(body))),
      });
    },
  };
}

/** `POST /object/copy`: a new row pointing at the source's bytes; `x-upsert`, `If-Match` and `If-None-Match` judge the destination. */
function copyRoute(deps: ObjectChangeRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.copy,
    async handle(routed) {
      const { request } = routed;
      const rule = writeRuleOf(request, upsertAskedOf(request));
      const body = await jsonBodyOf(request, ObjectModel.transfer);
      const copy = { ...transferOf(body), rule };
      return keyedMutation(deps, routed, PATTERN.copy, {
        operation: STORAGE_OPERATION.objectCopy,
        body: { ...body, rule },
        run: async (tx, call) =>
          changedAnswer(await deps.changes.copy(tx, call, copy)),
      });
    },
  };
}

/** `DELETE /object/:bucket/*name`: 204, or 404 for a file the caller may not delete or see. */
function deleteOneRoute(deps: ObjectChangeRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.delete,
    pattern: PATTERN.object,
    handle: (routed) =>
      keyedMutation(deps, routed, PATTERN.object, {
        operation: STORAGE_OPERATION.objectDelete,
        body: null,
        run: async (tx) => {
          const target = {
            bucketName: routed.params.bucket ?? "",
            name: routed.params.name ?? "",
          };
          await deps.changes.removeOne(tx, target);
          return { status: STATUS.noContent, body: null };
        },
      }),
  };
}

/** `DELETE /object/:bucket` with `{ prefixes }`: the named files the caller may delete, each answered; a name with no file is skipped. */
function deleteManyRoute(deps: ObjectChangeRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.delete,
    pattern: PATTERN.bucket,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, ObjectModel.deleteMany);
      const request = {
        bucketName: routed.params.bucket ?? "",
        names: body.prefixes,
      };
      return keyedMutation(deps, routed, PATTERN.bucket, {
        operation: STORAGE_OPERATION.objectDeleteMany,
        body,
        run: async (tx) =>
          deletedAnswer(await deps.changes.removeMany(tx, request)),
      });
    },
  };
}

/** Moves, copies and deletes under `/storage/v1/object`: supabase/storage's paths and bodies; deletes drop rows alone. */
export function createObjectChangeRoutes(
  deps: ObjectChangeRouteDeps,
): readonly StorageRoute[] {
  return [
    moveRoute(deps),
    copyRoute(deps),
    deleteManyRoute(deps),
    deleteOneRoute(deps),
  ];
}
