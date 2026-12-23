/** Every refusal the server sends: its stable code, its HTTP status and its public message. A code is never renamed or reused. */
export const ERROR_CODES = {
  bad_request: {
    status: 400,
    message: "The request could not be understood.",
  },
  unprocessable: {
    status: 422,
    message: "Validation failed.",
  },
  forbidden: {
    status: 403,
    message: "This action is not permitted.",
  },
  not_found: {
    status: 404,
    message: "The requested resource was not found.",
  },
  method_not_allowed: {
    status: 405,
    message: "This method is not allowed on this resource.",
  },
  conflict: {
    status: 409,
    message: "The request conflicts with the current state.",
  },
  unavailable: {
    status: 503,
    message: "The service is temporarily unavailable.",
  },
  internal: {
    status: 500,
    message: "Something went wrong.",
  },
  api_key_required: {
    status: 401,
    message: "This request needs an API key.",
  },
  api_key_invalid: {
    status: 401,
    message: "The API key is not valid.",
  },
  api_key_kind_not_allowed: {
    status: 403,
    message: "This kind of API key cannot be used here.",
  },
  user_token_invalid: {
    status: 401,
    message: "The user token is not valid.",
  },
  cors_origin_not_allowed: {
    status: 403,
    message: "This origin is not allowed.",
  },
  idempotency_key_invalid: {
    status: 400,
    message: "The Idempotency-Key header is not in the accepted format.",
  },
  idempotency_key_reused: {
    status: 422,
    message:
      "This Idempotency-Key was already used with a different request. Send a new key for a new request.",
  },
  idempotency_request_in_progress: {
    status: 409,
    message:
      "A request with this Idempotency-Key is still in progress. Retry once it has finished.",
  },
  cursor_invalid: {
    status: 400,
    message:
      "The cursor is not valid for this list. Start again from the first page.",
  },
  request_body_too_large: {
    status: 413,
    message: "The request body is too large.",
  },
  storage_file_too_large: {
    status: 413,
    message: "This file is larger than this bucket or server allows.",
  },
  storage_mime_type_not_allowed: {
    status: 415,
    message: "This type of file is not allowed in this bucket.",
  },
  storage_public_buckets_not_allowed: {
    status: 403,
    message: "Public buckets are turned off on this server.",
  },
  storage_bucket_not_found: {
    status: 404,
    message: "This bucket does not exist, or you cannot see it.",
  },
  storage_bucket_already_exists: {
    status: 409,
    message: "A bucket with this name already exists.",
  },
  storage_bucket_not_empty: {
    status: 409,
    message: "This bucket still holds files. Empty it first.",
  },
  storage_bucket_limit_above_settings: {
    status: 422,
    message:
      "This bucket limit is less strict than the server's storage settings allow.",
  },
  storage_name_invalid: {
    status: 422,
    message: "This bucket or file name is not allowed.",
  },
  storage_object_not_found: {
    status: 404,
    message: "This file does not exist, or you cannot see it.",
  },
  storage_object_already_exists: {
    status: 409,
    message: "A file with this name already exists. Set upsert to replace it.",
  },
  storage_access_denied: {
    status: 403,
    message: "The bucket's policies do not allow this.",
  },
  storage_range_not_satisfiable: {
    status: 416,
    message: "The requested range is outside the file.",
  },
  storage_length_required: {
    status: 411,
    message: "Send the file's size in the Content-Length header.",
  },
  storage_policy_not_found: {
    status: 404,
    message: "This policy does not exist on this bucket.",
  },
  storage_policy_invalid: {
    status: 422,
    message:
      "This policy is not allowed. Check the reason, the operation and the condition.",
  },
  storage_precondition_failed: {
    status: 412,
    message:
      "The file changed or exists against the If-Match or If-None-Match you sent. Read it again and retry.",
  },
  storage_signed_url_invalid: {
    status: 403,
    message:
      "This signed URL is not valid for this file or action. Ask for a new one.",
  },
  storage_signed_url_expired: {
    status: 403,
    message: "This signed URL has expired. Ask for a new one.",
  },
  storage_signed_url_expiry_above_settings: {
    status: 422,
    message: "This expiry is longer than the server's storage settings allow.",
  },
  storage_upload_session_not_found: {
    status: 404,
    message: "This upload session does not exist, has ended or is not yours.",
  },
  storage_upload_session_expired: {
    status: 410,
    message: "This upload session has expired. Start a new one.",
  },
  storage_upload_incomplete: {
    status: 409,
    message:
      "Some parts are missing or have the wrong size. List the parts, upload the missing ones and try again.",
  },
  storage_upload_part_out_of_range: {
    status: 422,
    message: "This part number is outside the session's parts.",
  },
  storage_cache_control_invalid: {
    status: 400,
    message:
      "This Cache-Control value is not allowed. Use max-age with a number of seconds within the server's limit, no-cache, no-store, public or private.",
  },
  storage_metadata_invalid: {
    status: 400,
    message:
      "This metadata is not allowed. Send a JSON object of allowed keys with text, number, true, false or null values, within the server's size and key limits.",
  },
} as const satisfies {
  readonly [Code: string]: {
    readonly status: number;
    readonly message: string;
  };
};

export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.hasOwn(ERROR_CODES, value);
}

/** The media type a problem is sent as (RFC 9457 section 3). */
export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** RFC 9457 problem details; `code` and any other extra field are extension members (section 3.2). */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly code: ErrorCode;
}
