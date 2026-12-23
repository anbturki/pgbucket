import { z } from "zod";
import { STORAGE_OBJECT_METADATA_LIMITS } from "../constants";

const LIMITS = STORAGE_OBJECT_METADATA_LIMITS;

/** A file's `Cache-Control` as a body names it; its directives, and a `max-age` within the server's ceiling, are judged by the use case. */
export const cacheControl = z.string().min(1).max(LIMITS.cacheControlMaxLength);

/** A file's custom metadata: a flat object of text, number, boolean or `null` values; its size and key count are judged by the use case. */
export const objectMetadata = z.record(
  z.string().regex(new RegExp(LIMITS.keyPattern)),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
