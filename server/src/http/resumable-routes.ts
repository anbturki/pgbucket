import type { Server } from "@tus/server";
import type { ResumableLifecycle } from "../application/resumable-lifecycle";
import type { RoutedCall, StorageRoute } from "../application/storage-routes";
import { byteKeyOf, isByteKey } from "../bytes/byte-key";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_TUS_HEADER,
} from "../constants";
import { AppError } from "../errors";
import type { Logger } from "../logger";
import { problemOf } from "../problem-response";
import { endingAtDisconnect } from "./resumable-body";
import type {
  ResumableExchange,
  ResumableExchanges,
} from "./resumable-exchange";
import { ResumableModel } from "./resumable-model";
import { storageCallOf } from "./storage-request";

const { upload, resumable } = STORAGE_API_SEGMENT;

/** supabase/storage's TUS endpoint, beside the multipart sessions under `/upload`. */
export const RESUMABLE_PATH = `/${upload}/${resumable}`;

const PATTERN = {
  uploads: RESUMABLE_PATH,
  upload: `${RESUMABLE_PATH}/:id`,
} as const;

const TUS_RESUMABLE_HEADER = STORAGE_TUS_HEADER.tusResumable;
const UPLOAD_EXPIRES_HEADER = STORAGE_TUS_HEADER.uploadExpires;
const NO_CONTENT = 204;
const CREATED = 201;

export interface ResumableRouteDeps {
  readonly server: Server;
  readonly lifecycle: ResumableLifecycle;
  readonly exchanges: ResumableExchanges;
  readonly logger: Logger;
  readonly installationId: string;
}

/** The byte key the path's id names; text that names none is no upload. */
function askedKeyOf(installationId: string, routed: RoutedCall): string {
  const id = ResumableModel.uploadId.safeParse(routed.params.id);
  const byteKey = byteKeyOf(installationId, id.data ?? "");
  if (!id.success || !isByteKey(byteKey)) {
    throw new AppError("storage_upload_session_not_found");
  }
  return byteKey;
}

/** A refusal a hook raised is a problem document; anything else is logged by its type and answered `internal`, never with its text. */
function failureResponse(
  deps: ResumableRouteDeps,
  failure: unknown,
  instance: string,
): Response {
  if (failure instanceof AppError) return problemOf(failure, instance);
  const type = failure instanceof Error ? failure.name : typeof failure;
  deps.logger.error({ type }, "resumable upload failed");
  return problemOf(new AppError("internal"), instance);
}

function withExpiry(response: Response, exchange: ResumableExchange) {
  const isAnswered =
    response.status === CREATED || response.status === NO_CONTENT;
  if (exchange.upload === null || !isAnswered) return response;
  const expires = exchange.upload.expiresAt.toUTCString();
  response.headers.set(UPLOAD_EXPIRES_HEADER, expires);
  return response;
}

async function settled(
  deps: ResumableRouteDeps,
  exchange: ResumableExchange,
  response: Response,
): Promise<Response> {
  const { call, byteKey } = exchange;
  const isTerminated =
    call.method === HTTP_METHOD.delete && response.status === NO_CONTENT;
  if (!isTerminated) return withExpiry(response, exchange);
  if (byteKey !== null) await deps.lifecycle.forget(call, byteKey);
  return response;
}

/** One request handed to the TUS library with its caller beside it; the library's own refusals keep the protocol's text. */
async function serve(
  deps: ResumableRouteDeps,
  routed: RoutedCall,
  target: { readonly pattern: string; readonly byteKey: string | null },
): Promise<Response> {
  const exchange: ResumableExchange = {
    call: storageCallOf(routed, target.pattern),
    pool: routed.pool,
    byteKey: target.byteKey,
    upload: null,
    failure: null,
  };
  const request = endingAtDisconnect(routed.request);
  deps.exchanges.open(request, exchange);
  const response = await deps.server.handleWeb(request);
  if (exchange.failure === null) return settled(deps, exchange, response);
  const instance = new URL(routed.request.url).pathname;
  const refused = failureResponse(deps, exchange.failure, instance);
  const version = response.headers.get(TUS_RESUMABLE_HEADER);
  if (version !== null) refused.headers.set(TUS_RESUMABLE_HEADER, version);
  return refused;
}

/** Resumable uploads, TUS 1.0.0: `POST /upload/resumable` begins one (`Upload-Length`, `Upload-Metadata` with `bucketName`, `objectName`, `contentType`, `cacheControl`, and `x-upsert`), `HEAD`, `PATCH` and `DELETE /upload/resumable/:id` read its offset, add bytes and end it. */
export function createResumableRoutes(
  deps: ResumableRouteDeps,
): readonly StorageRoute[] {
  const create: StorageRoute = {
    method: HTTP_METHOD.post,
    pattern: PATTERN.uploads,
    handle: (routed) =>
      serve(deps, routed, { pattern: PATTERN.uploads, byteKey: null }),
  };
  const methods = [HTTP_METHOD.head, HTTP_METHOD.patch, HTTP_METHOD.delete];
  const onUpload = methods.map(
    (method): StorageRoute => ({
      method,
      pattern: PATTERN.upload,
      handle: (routed) =>
        serve(deps, routed, {
          pattern: PATTERN.upload,
          byteKey: askedKeyOf(deps.installationId, routed),
        }),
    }),
  );
  return [create, ...onUpload];
}
