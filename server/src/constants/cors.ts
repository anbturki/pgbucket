/** The CORS protocol's request and response headers (Fetch Standard, "CORS protocol"). */
export const CORS_HEADER = {
  origin: "origin",
  requestMethod: "access-control-request-method",
  requestHeaders: "access-control-request-headers",
  allowOrigin: "access-control-allow-origin",
  allowCredentials: "access-control-allow-credentials",
  allowMethods: "access-control-allow-methods",
  allowHeaders: "access-control-allow-headers",
  exposeHeaders: "access-control-expose-headers",
  maxAge: "access-control-max-age",
  vary: "vary",
} as const;

/** The prefix every CORS response header shares (Fetch Standard, HTTP responses). */
export const CORS_RESPONSE_HEADER_PREFIX = "access-control-";

export const CORS_PREFLIGHT_METHOD = "OPTIONS";

/** How long a browser may keep a preflight answer. */
export const CORS_PREFLIGHT_MAX_AGE_SECONDS = 600;

/** Never allowed in a bucket's `cors_origins`. */
export const CORS_ANY_ORIGIN = "*";

/** What a browser sends for a sandboxed or file origin (RFC 6454 section 7.3): never allowed. */
const OPAQUE_ORIGIN = "null";

/** The `Vary` value that keeps one cached answer per origin. */
const VARY_ORIGIN = "Origin";

/** A browser's origin a policy may judge: present, and not the opaque `null`. */
export function isJudgedOrigin(origin: string | null): origin is string {
  return origin !== null && origin !== "" && origin !== OPAQUE_ORIGIN;
}

/** Adds `Vary: Origin` unless the headers already vary by it (Fetch Standard, "CORS protocol and HTTP caches"). */
export function withVaryOrigin(headers: Headers): void {
  const listed = headers.get(CORS_HEADER.vary) ?? "";
  const varies = listed
    .split(",")
    .some((name) => name.trim().toLowerCase() === CORS_HEADER.origin);
  if (!varies) headers.append(CORS_HEADER.vary, VARY_ORIGIN);
}
