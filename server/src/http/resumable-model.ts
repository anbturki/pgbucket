import { z } from "zod";
import {
  MIME_TYPE_LIMITS,
  STORAGE_API_LIMITS,
  STORAGE_BUCKET_NAME_PATTERN,
} from "../constants";

/** `cacheControl` as supabase/storage reads it: whole seconds, kept on the bytes as `max-age`. */
const MAX_AGE_SECONDS = /^\d{1,10}$/;

/**
 * A resumable upload's `Upload-Metadata` (TUS 1.0.0, Creation), by
 * supabase/storage's keys so its clients' uploads work unchanged: the bucket
 * and object to write, the type, the cache life and the custom metadata as
 * JSON text. Any other key is dropped.
 */
export const ResumableModel = {
  metadata: z.object({
    bucketName: z.string().regex(new RegExp(STORAGE_BUCKET_NAME_PATTERN)),
    objectName: z.string().min(1).max(STORAGE_API_LIMITS.objectNameMaxBytes),
    contentType: z.string().min(1).max(MIME_TYPE_LIMITS.maxLength).nullish(),
    cacheControl: z.string().regex(MAX_AGE_SECONDS).nullish(),
    metadata: z.string().min(1).nullish(),
  }),
  uploadId: z.uuid(),
} as const;

export type ResumableMetadata = z.infer<typeof ResumableModel.metadata>;
