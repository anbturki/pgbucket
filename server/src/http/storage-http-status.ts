/** The success statuses the storage routes answer with (RFC 9110 section 15.3). */
export const STORAGE_HTTP_STATUS = {
  ok: 200,
  created: 201,
  noContent: 204,
  partialContent: 206,
} as const;
