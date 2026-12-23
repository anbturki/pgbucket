import { z } from "zod";
import { MAX_MULTIPART_PART_NUMBER } from "../bytes/byte-store";
import {
  LIMIT_SETTINGS,
  MIME_TYPE_LIMITS,
  STORAGE_API_LIMITS,
  STORAGE_BUCKET_NAME_PATTERN,
} from "../constants";
import { cacheControl, objectMetadata } from "./object-metadata-model";

/** A multipart session's requests; sizes and types are judged again by the use case against the settings. */
export const MultipartModel = {
  create: z.strictObject({
    bucket_name: z.string().regex(new RegExp(STORAGE_BUCKET_NAME_PATTERN)),
    object_name: z.string().min(1).max(STORAGE_API_LIMITS.objectNameMaxBytes),
    size_bytes: z
      .number()
      .int()
      .min(1)
      .max(LIMIT_SETTINGS.maxFileSizeBytes.maximum),
    content_type: z.string().min(1).max(MIME_TYPE_LIMITS.maxLength).optional(),
    cache_control: cacheControl.optional(),
    metadata: objectMetadata.optional(),
  }),
  signParts: z.strictObject({
    part_numbers: z
      .array(z.number().int().min(1).max(MAX_MULTIPART_PART_NUMBER))
      .min(1)
      .max(STORAGE_API_LIMITS.partNumbersPerSign),
  }),
  sessionId: z.uuid(),
} as const;
