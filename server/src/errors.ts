import {
  ERROR_CODES,
  type ErrorCode,
  PROBLEM_CONTENT_TYPE,
  type ProblemDetails,
} from "./constants";

export { type ErrorCode, PROBLEM_CONTENT_TYPE, type ProblemDetails };

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface AppErrorOptions {
  /** Extension members of the problem body (RFC 9457 section 3.2). */
  readonly extensions?: Readonly<Record<string, JsonValue>>;
  /** For the server's log only, never sent. */
  readonly cause?: unknown;
}

const PROBLEM_TYPE_BASE = "urn:problem-type:storage";

/** The one error the server throws on purpose; anything else that escapes is answered as `internal`, its message never sent. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly extensions: Readonly<Record<string, JsonValue>> | undefined;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    super(ERROR_CODES[code].message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_CODES[code].status;
    this.extensions = options.extensions;
  }
}

/** A type alias, not an interface, so it is assignable to `JsonValue`. */
export type ProblemBody = {
  readonly [Key in keyof ProblemDetails]: ProblemDetails[Key];
};

export function toProblemDetails(
  error: AppError,
  instance: string,
): ProblemBody {
  return {
    type: `${PROBLEM_TYPE_BASE}:${error.code}`,
    title: error.code,
    status: error.status,
    detail: error.message,
    instance,
    code: error.code,
    ...error.extensions,
  };
}
