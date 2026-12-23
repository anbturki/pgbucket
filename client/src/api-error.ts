import { hasStrings, isFields } from "./guards";
import {
  API_KEY_HEADER,
  type ErrorCode,
  type ProblemDetails,
  REQUEST_ID_HEADER,
} from "./protocol";

const AUTHORIZATION = "authorization";
const RETRY_AFTER = "retry-after";
const MS_PER_SECOND = 1_000;
const WHOLE_SECONDS = /^\d+$/;

/** A problem as received: a newer server may send a code this client does not know yet. */
export type ReceivedProblem = Omit<ProblemDetails, "code"> & {
  readonly code: ErrorCode | (string & {});
};

/** A request the server refused: the problem it sent, the request id its log carries, and when to try again if it said. */
export class StorageApiError extends Error {
  readonly status: number;
  readonly code: ReceivedProblem["code"];

  constructor(
    readonly problem: ReceivedProblem,
    readonly requestId: string | null,
    readonly retryAfter: Date | null,
  ) {
    super(problem.detail);
    this.name = "StorageApiError";
    this.status = problem.status;
    this.code = problem.code;
  }
}

function isProblem(value: unknown): value is ReceivedProblem {
  return (
    isFields(value) &&
    typeof value.status === "number" &&
    hasStrings(value, ["type", "title", "detail", "code"])
  );
}

/** Seconds or an HTTP date (RFC 9110 section 10.2.3). */
function retryAfterOf(headers: Headers): Date | null {
  const value = headers.get(RETRY_AFTER);
  if (value === null) return null;
  if (WHOLE_SECONDS.test(value)) {
    return new Date(Date.now() + Number(value) * MS_PER_SECOND);
  }
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** An answer with no problem in it came from something in front of the server, such as a proxy. */
function unknownProblem(response: Response, url: URL): ReceivedProblem {
  return {
    type: "about:blank",
    title: response.statusText,
    status: response.status,
    detail: `The server answered ${response.status}.`,
    instance: url.pathname,
    code: "unknown",
  };
}

export async function refusalOf(
  response: Response,
  url: URL,
): Promise<StorageApiError> {
  const body: unknown = await response.json().catch(() => null);
  const problem = isProblem(body) ? body : unknownProblem(response, url);
  const requestId = response.headers.get(REQUEST_ID_HEADER);
  return new StorageApiError(
    problem,
    requestId,
    retryAfterOf(response.headers),
  );
}

export interface AppCaller {
  readonly apiKey: string;
  readonly accessToken: string | null;
}

/** Sets the caller's key and, with a user signed in, `Authorization: Bearer`. */
export function appHeadersOf(caller: AppCaller, headers: Headers): Headers {
  headers.set(API_KEY_HEADER, caller.apiKey);
  if (caller.accessToken !== null) {
    headers.set(AUTHORIZATION, `Bearer ${caller.accessToken}`);
  }
  return headers;
}
