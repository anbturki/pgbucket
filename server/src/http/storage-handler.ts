import type { DatabasePool } from "../application/database-pool";
import {
  matchRoute,
  type RouteParams,
  type StorageRoute,
} from "../application/storage-routes";
import {
  HTTP_METHOD,
  REQUEST_ID_HEADER,
  STORAGE_OPENAPI_PATH,
  STORAGE_PATH_PREFIX,
  type StorageSettings,
} from "../constants";
import { AppError } from "../errors";
import type { Logger } from "../logger";
import { problemOf, problemResponse } from "../problem-response";
import type { StorageCors } from "./storage-cors";
import { storageOpenApiDocumentOf } from "./storage-openapi";
import type { StoragePrincipals } from "./storage-principals";

export interface Readiness {
  readonly ready: boolean;
  /** The statements an administrator has to run on the database first. */
  readonly run: readonly string[];
  /** After those statements, the backup has to be restored once more. */
  readonly restoreAgain: boolean;
}

export const RESTORE_AGAIN =
  "The roles users' calls run as have no grants in this database. If it was just restored without the roles, the access rules are lost too: restore it again, into an empty database, with the roles in place. If not, run: grant usage on schema storage to anon, authenticated;";

export interface StorageHandlerDeps {
  readonly pool: DatabasePool;
  readonly settings: StorageSettings;
  /** The database role the server connects as. */
  readonly login: string;
  /** Where clients reach the server, with no path. */
  readonly publicUrl: string;
  readonly principals: StoragePrincipals;
  readonly routes: readonly StorageRoute[];
  readonly cors: StorageCors;
  readonly readiness: () => Promise<Readiness>;
  readonly now: () => Date;
  readonly newId: () => string;
  readonly logger: Logger;
}

const PROBE_PATHS = { health: "/healthz", readiness: "/readyz" } as const;
const NOT_READY_STATUS = 503;
const PREFIX_ROOT = "/";
const ALLOW_SEPARATOR = ", ";

/** What is known of a call as it goes, for its one log line. */
interface CallTrace {
  route: string | null;
  keyId: string | null;
}

interface ArrivedCall {
  readonly request: Request;
  readonly url: URL;
  readonly path: string;
  readonly requestId: string;
  readonly clientAddress: string;
  readonly trace: CallTrace;
}

/** The path under the published prefix (`/` for the prefix itself); `null` for any path outside it. */
function pathUnderPrefix(pathname: string): string | null {
  if (pathname === STORAGE_PATH_PREFIX) return PREFIX_ROOT;
  if (!pathname.startsWith(`${STORAGE_PATH_PREFIX}/`)) return null;
  return pathname.slice(STORAGE_PATH_PREFIX.length);
}

async function readinessOf(deps: StorageHandlerDeps): Promise<Response> {
  const { ready, run, restoreAgain } = await deps.readiness();
  if (ready) return Response.json({ status: "ok" });
  const body = {
    status: "unavailable",
    run: run.length ? run : undefined,
    detail: restoreAgain ? RESTORE_AGAIN : undefined,
  };
  return Response.json(body, { status: NOT_READY_STATUS });
}

interface MatchedRoute {
  readonly route: StorageRoute;
  readonly params: RouteParams;
}

/** The first route whose pattern and method match; a path other methods take is 405 with `Allow` (RFC 9110 section 15.5.6), any other 404. */
function routeFor(
  routes: readonly StorageRoute[],
  method: string,
  path: string,
): MatchedRoute {
  const allowed: string[] = [];
  for (const route of routes) {
    const params = matchRoute(route.pattern, path);
    if (params === null) continue;
    if (route.method === method) return { route, params };
    allowed.push(route.method);
  }
  if (!allowed.length) throw new AppError("not_found");
  const allow = [...new Set(allowed)].sort().join(ALLOW_SEPARATOR);
  throw new AppError("method_not_allowed", { extensions: { allow } });
}

/** A refusal as its problem; anything else is logged by its type alone and answered `internal`, so no message of a library or the database reaches a client. */
function failureResponse(
  deps: StorageHandlerDeps,
  error: unknown,
  call: Pick<ArrivedCall, "url" | "requestId">,
): Response {
  const { requestId, url } = call;
  if (!(error instanceof AppError)) {
    const type = error instanceof Error ? error.name : typeof error;
    deps.logger.error({ requestId, type, err: error }, "request failed");
    return problemResponse("internal", url.pathname);
  }
  const response = problemOf(error, url.pathname);
  const allow = error.extensions?.allow;
  if (typeof allow === "string") response.headers.set("allow", allow);
  return response;
}

async function routedAnswer(
  deps: StorageHandlerDeps,
  call: ArrivedCall,
  { route, params }: MatchedRoute,
): Promise<Response> {
  const { request, path, requestId, clientAddress, trace } = call;
  const { pool, settings, login } = deps;
  const principal = await deps.principals(request, {
    requestId,
    clientAddress,
    keyless: route.keyless === true,
  });
  trace.keyId = principal.caller.keyId;
  return route.handle({
    request,
    path,
    principal,
    settings,
    login,
    pool,
    params,
  });
}

async function answerOf(
  deps: StorageHandlerDeps,
  call: ArrivedCall,
): Promise<Response> {
  const { request, path, trace } = call;
  if (request.method === HTTP_METHOD.options) {
    return deps.cors.preflight(request, path);
  }
  const isReference =
    path === STORAGE_OPENAPI_PATH && request.method === HTTP_METHOD.get;
  if (isReference) {
    return Response.json(storageOpenApiDocumentOf(deps.publicUrl));
  }
  const matched = routeFor(deps.routes, request.method, path);
  trace.route = matched.route.pattern;
  const answer = await routedAnswer(deps, call, matched).catch(
    (error: unknown) => failureResponse(deps, error, call),
  );
  return deps.cors.withCors(answer, { request, params: matched.params });
}

async function storageAnswer(
  deps: StorageHandlerDeps,
  call: ArrivedCall,
): Promise<Response> {
  const startedAt = deps.now().getTime();
  const response = await answerOf(deps, call).catch((error: unknown) =>
    failureResponse(deps, error, call),
  );
  response.headers.set(REQUEST_ID_HEADER, call.requestId);
  deps.logger.info(
    {
      requestId: call.requestId,
      keyId: call.trace.keyId,
      method: call.request.method,
      route: call.trace.route,
      status: response.status,
      durationMs: deps.now().getTime() - startedAt,
    },
    "request answered",
  );
  return response;
}

/** The server's one handler: the two probes, then every path under `/storage/v1`. */
export function createStorageHandler(deps: StorageHandlerDeps) {
  return async function handle(
    request: Request,
    clientAddress: string,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === PROBE_PATHS.health) {
      return Response.json({ status: "ok" });
    }
    if (url.pathname === PROBE_PATHS.readiness) return readinessOf(deps);
    const path = pathUnderPrefix(url.pathname);
    if (path === null) return problemResponse("not_found", "");
    return storageAnswer(deps, {
      request,
      url,
      path,
      requestId: deps.newId(),
      clientAddress,
      trace: { route: null, keyId: null },
    });
  };
}
