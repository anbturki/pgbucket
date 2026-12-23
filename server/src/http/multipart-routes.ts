import type { MultipartCompletion } from "../application/multipart-completion";
import type { MultipartSessions } from "../application/multipart-sessions";
import type { UploadAnswerOf } from "../application/object-uploads";
import { isNewObject } from "../application/object-writes";
import type { RoutedCall, StorageRoute } from "../application/storage-routes";
import type { UploadedPart } from "../bytes/byte-store";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
} from "../constants";
import { AppError } from "../errors";
import { type KeyedMutationDeps, keyedMutation } from "./keyed-mutation";
import type { ListPage, ListPages } from "./list-pages";
import { MultipartModel } from "./multipart-model";
import {
  landedPartView,
  sessionDetailsView,
  sessionView,
  signedPartView,
} from "./multipart-views";
import { upsertAskedOf } from "./object-headers";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";
import { json, jsonBodyOf, storageCallOf } from "./storage-request";
import { objectView } from "./storage-views";

export interface MultipartRouteDeps extends KeyedMutationDeps {
  readonly sessions: MultipartSessions;
  readonly completion: MultipartCompletion;
  readonly pages: ListPages;
}

const { upload, multipart, parts, complete } = STORAGE_API_SEGMENT;
const SESSIONS = `/${upload}/${multipart}`;

const PATTERN = {
  sessions: SESSIONS,
  session: `${SESSIONS}/:id`,
  parts: `${SESSIONS}/:id/${parts}`,
  complete: `${SESSIONS}/:id/${complete}`,
} as const;

/** The session id the path names; text that is no id names no session. */
function sessionIdOf(routed: RoutedCall): string {
  const id = MultipartModel.sessionId.safeParse(routed.params.id);
  if (!id.success) throw new AppError("storage_upload_session_not_found");
  return id.data;
}

function createRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.sessions,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, MultipartModel.create);
      const upsert = upsertAskedOf(routed.request);
      const call = storageCallOf(routed, PATTERN.sessions);
      const admitted = await deps.sessions.admit(call, {
        bucketName: body.bucket_name,
        objectName: body.object_name,
        contentType: body.content_type ?? null,
        cacheControl: body.cache_control ?? null,
        metadata: body.metadata ?? null,
        sizeBytes: body.size_bytes,
        upsert,
      });
      return keyedMutation(deps, routed, PATTERN.sessions, {
        operation: STORAGE_OPERATION.multipartCreate,
        body: { ...body, upsert },
        run: async (tx, keyedCall) => {
          const session = await deps.sessions.open(tx, keyedCall, admitted);
          return {
            status: STORAGE_HTTP_STATUS.created,
            body: sessionView(session),
          };
        },
      });
    },
  };
}

function detailsRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern: PATTERN.session,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.session);
      const details = await deps.sessions.details(call, sessionIdOf(routed));
      return json(STORAGE_HTTP_STATUS.ok, sessionDetailsView(details));
    },
  };
}

function signPartsRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.parts,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, MultipartModel.signParts);
      const call = storageCallOf(routed, PATTERN.parts);
      const id = sessionIdOf(routed);
      const signed = await deps.sessions.signParts(call, id, body.part_numbers);
      return json(STORAGE_HTTP_STATUS.ok, { data: signed.map(signedPartView) });
    },
  };
}

/** One page of the landed parts, by part number: `limit + 1` read, the extra one only saying more follow. */
function pageOfParts(landed: readonly UploadedPart[], page: ListPage) {
  const after = page.after === null ? 0 : Number(page.after);
  const following = landed.filter((part) => part.partNumber > after);
  return following.slice(0, page.limit + 1);
}

function listPartsRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern: PATTERN.parts,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.parts);
      const query = new URL(routed.request.url).searchParams;
      const page = deps.pages.pageOf(query, call.path);
      const landed = await deps.sessions.listParts(call, sessionIdOf(routed));
      const envelope = deps.pages.envelopeOf(pageOfParts(landed, page), page, {
        scope: call.path,
        view: landedPartView,
        positionOf: (part) => String(part.partNumber),
      });
      return json(STORAGE_HTTP_STATUS.ok, envelope);
    },
  };
}

/** A completion that made the file answers 201, one that replaced a file 200. */
const completionAnswerOf: UploadAnswerOf = (stored, bucket) => {
  const isNew = isNewObject(stored);
  const status = isNew ? STORAGE_HTTP_STATUS.created : STORAGE_HTTP_STATUS.ok;
  return { status, body: objectView(stored, bucket) };
};

function completeRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.complete,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.complete);
      const prepared = await deps.completion.prepare(call, sessionIdOf(routed));
      return keyedMutation(deps, routed, PATTERN.complete, {
        operation: STORAGE_OPERATION.multipartComplete,
        body: null,
        run: (tx, keyedCall) =>
          deps.completion.finish(tx, keyedCall, prepared, completionAnswerOf),
      });
    },
  };
}

function abortRoute(deps: MultipartRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.delete,
    pattern: PATTERN.session,
    handle(routed) {
      const id = sessionIdOf(routed);
      return keyedMutation(deps, routed, PATTERN.session, {
        operation: STORAGE_OPERATION.multipartAbort,
        body: null,
        run: async (tx, call) => {
          await deps.sessions.abort(tx, call, id);
          return { status: STORAGE_HTTP_STATUS.noContent, body: null };
        },
      });
    },
  };
}

/** Multipart upload sessions under `/storage/v1/upload/multipart`. */
export function createMultipartRoutes(
  deps: MultipartRouteDeps,
): readonly StorageRoute[] {
  return [
    createRoute(deps),
    detailsRoute(deps),
    signPartsRoute(deps),
    listPartsRoute(deps),
    completeRoute(deps),
    abortRoute(deps),
  ];
}
