import type { z } from "zod";
import type { Answer } from "../application/keyed-answers";
import type { StorageCall } from "../application/storage-call";
import type { RoutedCall } from "../application/storage-routes";
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_PATTERN } from "../constants";
import { AppError, type JsonValue } from "../errors";
import { PROBLEM_CONTENT_TYPE } from "../problem-response";

/** A bucket request's JSON is a few fields; anything past this is refused unread. */
const MAX_JSON_BODY_BYTES = 65_536;
const FIRST_CLIENT_ERROR = 400;
const NO_CONTENT = 204;
const QUOTE = '"';

/** The key as sent bare or as an RFC 9651 String (draft-ietf-httpapi-idempotency-key-header-07 section 2.1); `null` without one. */
function idempotencyKeyOf(request: Request): string | null {
  const sent = request.headers.get(IDEMPOTENCY_KEY_HEADER);
  if (sent === null) return null;
  const isQuoted =
    sent.length > 1 && sent.startsWith(QUOTE) && sent.endsWith(QUOTE);
  const key = isQuoted ? sent.slice(1, -1) : sent;
  if (!IDEMPOTENCY_KEY_PATTERN.test(key))
    throw new AppError("idempotency_key_invalid");
  return key;
}

/** The use cases' view of a routed call, its route pattern scoping an idempotency key. */
export function storageCallOf(
  routed: RoutedCall,
  pattern: string,
): StorageCall {
  const url = new URL(routed.request.url);
  return {
    pool: routed.pool,
    settings: routed.settings,
    login: routed.login,
    principal: routed.principal,
    method: routed.request.method,
    path: url.pathname,
    route: pattern,
    idempotencyKey: idempotencyKeyOf(routed.request),
    signedPath: null,
  };
}

/** The body as text, read no further than `MAX_JSON_BODY_BYTES`: the server takes object-sized bodies, so a JSON route bounds its own. */
async function boundedTextOf(request: Request): Promise<string> {
  const chunks: Uint8Array[] = [];
  let read = 0;
  for await (const chunk of request.body ?? []) {
    read += chunk.byteLength;
    if (read > MAX_JSON_BODY_BYTES)
      throw new AppError("request_body_too_large");
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** A JSON body checked whole by `schema`: unreadable JSON is 400, a body the schema refuses 422 with a pointer at its first issue. */
export async function jsonBodyOf<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  const text = await boundedTextOf(request);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("bad_request");
  }
  const checked = schema.safeParse(parsed);
  if (checked.success) return checked.data;
  const path = checked.error.issues[0]?.path ?? [];
  throw new AppError("unprocessable", {
    extensions: { pointer: `#/${path.map(String).join("/")}` },
  });
}

export function json(status: number, body: JsonValue): Response {
  return Response.json(body, { status });
}

/** A mutation's answer, first or replayed: a refusal as a problem document, 204 with no body. */
export function answerResponse(answer: Answer): Response {
  if (answer.status === NO_CONTENT)
    return new Response(null, { status: NO_CONTENT });
  const isProblem = answer.status >= FIRST_CLIENT_ERROR;
  const headers = isProblem
    ? { "content-type": PROBLEM_CONTENT_TYPE }
    : undefined;
  return Response.json(answer.body, { status: answer.status, headers });
}
