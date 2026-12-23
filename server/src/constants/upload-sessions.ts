/** Where one multipart upload session stands: taking parts, its object written, or given up and its parts left for the byte store to drop. */
export const STORAGE_UPLOAD_SESSION_STATES = [
  "active",
  "completed",
  "aborted",
] as const;

export type StorageUploadSessionState =
  (typeof STORAGE_UPLOAD_SESSION_STATES)[number];

export const STORAGE_UPLOAD_SESSION_STATE = {
  active: "active",
  completed: "completed",
  aborted: "aborted",
} as const satisfies Record<string, StorageUploadSessionState>;

/** How many expired upload sessions one session create clears, each aborted at the byte store; the byte sweep aborts any upload left past every session's life. */
export const STORAGE_UPLOAD_SESSION_SWEEP = {
  sessionsPerPass: 25,
} as const;
