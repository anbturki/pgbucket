import {
  actualHeadersOf,
  isOriginAllowed,
  preflightHeadersOf,
} from "../application/cors-policy";
import type { DatabasePool } from "../application/database-pool";
import {
  matchRoute,
  type RouteParams,
  type StorageRoute,
} from "../application/storage-routes";
import type { StorageTablesOf } from "../application/storage-tables";
import {
  CORS_HEADER,
  CORS_RESPONSE_HEADER_PREFIX,
  isJudgedOrigin,
  withVaryOrigin,
} from "../constants";
import { problemResponse } from "../problem-response";

const NO_CONTENT = 204;

export interface StorageCorsDeps {
  readonly pool: DatabasePool;
  readonly routes: readonly StorageRoute[];
  readonly tables: StorageTablesOf;
}

/** The params of the first route taking `method` on `path`; `null` when none does. */
function paramsOf(
  routes: readonly StorageRoute[],
  method: string,
  path: string,
): RouteParams | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    const params = matchRoute(route.pattern, path);
    if (params !== null) return params;
  }
  return null;
}

function refusedPreflight(instance: string): Response {
  const response = problemResponse("cors_origin_not_allowed", instance);
  withVaryOrigin(response.headers);
  return response;
}

async function preflightOf(
  deps: StorageCorsDeps,
  request: Request,
  path: string,
): Promise<Response> {
  const instance = new URL(request.url).pathname;
  const origin = request.headers.get(CORS_HEADER.origin);
  const method = request.headers.get(CORS_HEADER.requestMethod) ?? "";
  const params = paramsOf(deps.routes, method, path);
  if (!isJudgedOrigin(origin) || params === null) {
    return refusedPreflight(instance);
  }
  const target = { bucketName: params.bucket ?? null, origin };
  const allowed = await isOriginAllowed(deps.tables, deps.pool, target);
  if (!allowed) return refusedPreflight(instance);
  const headers = preflightHeadersOf(origin);
  return new Response(null, { status: NO_CONTENT, headers });
}

async function allowedOriginOf(
  deps: StorageCorsDeps,
  request: Request,
  params: RouteParams,
): Promise<string | null> {
  const origin = request.headers.get(CORS_HEADER.origin);
  if (!isJudgedOrigin(origin)) return null;
  const target = { bucketName: params.bucket ?? null, origin };
  const allowed = await isOriginAllowed(deps.tables, deps.pool, target);
  return allowed ? origin : null;
}

/** The answer with only the CORS headers set here: a route's own (`@tus/server` sets some) are dropped, and an origin no bucket lists gets none. */
async function withCorsOf(
  deps: StorageCorsDeps,
  response: Response,
  call: { readonly request: Request; readonly params: RouteParams },
): Promise<Response> {
  const headers = new Headers(response.headers);
  const routeOwn = [...headers.keys()].filter((name) =>
    name.startsWith(CORS_RESPONSE_HEADER_PREFIX),
  );
  for (const name of routeOwn) headers.delete(name);
  withVaryOrigin(headers);
  const origin = await allowedOriginOf(deps, call.request, call.params);
  const granted = origin === null ? {} : actualHeadersOf(origin);
  for (const [name, value] of Object.entries(granted)) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** CORS (Fetch Standard, CORS protocol) from each bucket's own `cors_origins`: a path naming no bucket takes an origin any bucket lists. */
export function createStorageCors(deps: StorageCorsDeps) {
  return {
    preflight: (request: Request, path: string) =>
      preflightOf(deps, request, path),
    withCors: (
      response: Response,
      call: { readonly request: Request; readonly params: RouteParams },
    ) => withCorsOf(deps, response, call),
  };
}

export type StorageCors = ReturnType<typeof createStorageCors>;
