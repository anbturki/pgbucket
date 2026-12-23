import { appHeadersOf, refusalOf } from "./api-error";
import {
  IDEMPOTENCY_KEY_HEADER,
  STORAGE_PATH_PREFIX,
  STORAGE_ROUTES,
  type StorageRouteName,
} from "./protocol";

/** Each named part of a route's path; an object's name may hold `/`. */
export type RouteParams = Readonly<Record<string, string>>;

export type QueryValue = string | number | boolean | null | undefined;

export interface StorageTransportOptions {
  readonly origin: string;
  readonly apiKey: string;
  /** The signed-in user's access token, sent as `Authorization: Bearer`; `null` calls as the key alone. */
  readonly accessToken: () => Promise<string | null>;
  readonly fetch: (request: Request) => Promise<Response>;
}

export interface StorageCall {
  readonly route: StorageRouteName;
  readonly params?: RouteParams;
  readonly query?: Readonly<Record<string, QueryValue>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: RequestInit["body"];
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

const JSON_TYPE = "application/json";
const SEPARATOR = "/";
const ONE_SEGMENT = ":";
const REST_SEGMENTS = "*";

/** URL parsing drops these segments, encoded or not (WHATWG URL, "single-dot" and "double-dot" segments), so the call would reach another route. */
const DOT_SEGMENTS: ReadonlySet<string> = new Set([".", ".."]);

function encodedSegment(segment: string): string {
  if (DOT_SEGMENTS.has(segment)) {
    throw new TypeError(`"${segment}" cannot be part of a storage path`);
  }
  return encodeURIComponent(segment);
}

function encodedName(name: string): string {
  return name.split(SEPARATOR).map(encodedSegment).join(SEPARATOR);
}

function filledPart(part: string, params: RouteParams): string {
  const isRest = part.startsWith(REST_SEGMENTS);
  if (!isRest && !part.startsWith(ONE_SEGMENT)) return part;
  const value = params[part.slice(1)];
  if (value === undefined || value === "") {
    throw new TypeError(`no value for ${part}`);
  }
  return isRest ? encodedName(value) : encodedSegment(value);
}

/** The route's path under the storage prefix, each part filled from `params`. */
export function storagePathOf(
  route: StorageRouteName,
  params: RouteParams = {},
): string {
  const parts = STORAGE_ROUTES[route].path.split(SEPARATOR);
  const filled = parts.map((part) => filledPart(part, params));
  return `${STORAGE_PATH_PREFIX}${filled.join(SEPARATOR)}`;
}

function urlOf(origin: string, call: StorageCall): URL {
  const url = new URL(storagePathOf(call.route, call.params), origin);
  for (const [name, value] of Object.entries(call.query ?? {})) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(name, String(value));
    }
  }
  return url;
}

/** A body sent as JSON, beside any other headers the call sends. */
export function jsonBody(
  value: unknown,
  headers: Readonly<Record<string, string>> = {},
) {
  return {
    body: JSON.stringify(value),
    headers: { ...headers, "content-type": JSON_TYPE },
  };
}

/** One server's `/storage/v1`: the key as `apikey`, the user's token beside it, RFC 9457 refusals as `StorageApiError`. */
export function createStorageTransport(options: StorageTransportOptions) {
  async function headersOf(call: StorageCall): Promise<Headers> {
    const caller = {
      apiKey: options.apiKey,
      accessToken: await options.accessToken(),
    };
    const headers = appHeadersOf(caller, new Headers(call.headers));
    if (call.idempotencyKey !== undefined) {
      headers.set(IDEMPOTENCY_KEY_HEADER, call.idempotencyKey);
    }
    return headers;
  }

  async function send(call: StorageCall): Promise<Response> {
    const url = urlOf(options.origin, call);
    const request = new Request(url.href, {
      method: STORAGE_ROUTES[call.route].method,
      headers: await headersOf(call),
      body: call.body,
      signal: call.signal,
    });
    const response = await options.fetch(request);
    if (!response.ok) throw await refusalOf(response, url);
    return response;
  }

  return {
    send,
    /** The answer's JSON, for the caller to narrow. */
    async json(call: StorageCall): Promise<unknown> {
      const response = await send(call);
      const answer: unknown = await response.json();
      return answer;
    },
    async empty(call: StorageCall): Promise<void> {
      const response = await send(call);
      await response.body?.cancel();
    },
    /** A request to a URL the server or the byte store signed, sent as given. */
    sendSigned: (request: Request) => options.fetch(request),
  };
}

export type StorageTransport = ReturnType<typeof createStorageTransport>;
