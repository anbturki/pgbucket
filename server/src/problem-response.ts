import {
  AppError,
  type ErrorCode,
  PROBLEM_CONTENT_TYPE,
  toProblemDetails,
} from "./errors";
import type { Logger } from "./logger";

export { PROBLEM_CONTENT_TYPE };

/** RFC 6750 section 3: a refused bearer token's challenge. */
const INVALID_TOKEN_CHALLENGE = 'Bearer error="invalid_token"';

/** RFC 9111 section 5.2.2.5: a refusal is never stored, or a shared cache keeps a miss for hours after the file exists. */
const REFUSAL_CACHE_CONTROL = "no-store";

function headersOf(code: ErrorCode): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": PROBLEM_CONTENT_TYPE,
    "cache-control": REFUSAL_CACHE_CONTROL,
  };
  if (code === "user_token_invalid") {
    headers["www-authenticate"] = INVALID_TOKEN_CHALLENGE;
  }
  return headers;
}

/** An RFC 9457 problem for a refusal, its extension members kept; `instance` is the published path the request named (`/storage/v1/...`), `""` for none. */
export function problemOf(error: AppError, instance: string): Response {
  return Response.json(toProblemDetails(error, instance), {
    status: error.status,
    headers: headersOf(error.code),
  });
}

export function problemResponse(code: ErrorCode, instance: string): Response {
  return problemOf(new AppError(code), instance);
}

/** `Bun.serve`'s `error` hook: anything that escapes a request is a 500 problem, logged by its type alone. */
export function createServerErrorResponder(logger: Logger) {
  return (error: Error): Response => {
    logger.error({ type: error.name }, "request failed");
    return problemResponse("internal", "");
  };
}
