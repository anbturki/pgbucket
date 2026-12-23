import { z } from "zod";
import {
  LIMIT_SETTINGS,
  MIME_TYPE_LIMITS,
  STORAGE_API_LIMITS,
  STORAGE_SIGNED_URL_LIMITS,
} from "../constants";

/** A life in seconds; the use case judges `signedUrlMaxTtlSeconds`, so a longer one is refused with its own code. */
const expiresInSeconds = z.number().int().min(1).optional();

export const SignedUrlModel = {
  download: z.strictObject({ expires_in_seconds: expiresInSeconds }),
  downloads: z.strictObject({
    expires_in_seconds: expiresInSeconds,
    paths: z
      .array(z.string().min(1).max(STORAGE_API_LIMITS.objectNameMaxBytes))
      .min(1)
      .max(STORAGE_SIGNED_URL_LIMITS.batchMaxPaths),
  }),
  upload: z.strictObject({
    expires_in_seconds: expiresInSeconds,
    content_type: z.string().min(1).max(MIME_TYPE_LIMITS.maxLength).optional(),
    max_size_bytes: z
      .number()
      .int()
      .min(1)
      .max(LIMIT_SETTINGS.maxFileSizeBytes.maximum)
      .optional(),
  }),
} as const;
