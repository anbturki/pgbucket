export const HTTP_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

export const HTTP_METHOD = {
  get: "GET",
  head: "HEAD",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
} as const satisfies { readonly [Key: string]: HttpMethod };

export const STORAGE_PATH_PREFIX = "/storage/v1";

export const API_KEY_HEADER = "apikey";

export const REQUEST_ID_HEADER = "x-request-id";

/** draft-ietf-httpapi-idempotency-key-header-07. */
export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
