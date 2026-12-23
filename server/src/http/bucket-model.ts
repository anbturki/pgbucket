import { z } from "zod";
import type { BucketInput } from "../application/bucket-rules";
import type { RoutedCall } from "../application/storage-routes";
import {
  LIMIT_SETTINGS,
  MIME_TYPE_LIMITS,
  STORAGE_API_LIMITS,
  STORAGE_BUCKET_ACCESS_LEVELS,
  STORAGE_BUCKET_NAME_PATTERN,
} from "../constants";
import { AppError } from "../errors";

/** Media types are checked against the catalogue by the use case, so a value outside it is refused with a pointer, not a schema failure. */
const fields = {
  access_level: z.enum(STORAGE_BUCKET_ACCESS_LEVELS).optional(),
  file_size_limit: z
    .number()
    .int()
    .min(1)
    .max(LIMIT_SETTINGS.maxFileSizeBytes.maximum)
    .nullable()
    .optional(),
  allowed_mime_types: z
    .array(z.string().min(1).max(MIME_TYPE_LIMITS.maxLength))
    .max(MIME_TYPE_LIMITS.maxAllowed)
    .nullable()
    .optional(),
  cors_origins: z
    .array(z.string().min(1).max(STORAGE_API_LIMITS.corsOriginMaxLength))
    .max(STORAGE_API_LIMITS.maxCorsOrigins)
    .nullable()
    .optional(),
};

const bucketName = z.string().regex(new RegExp(STORAGE_BUCKET_NAME_PATTERN));

export const BucketModel = {
  create: z.strictObject({ name: bucketName, ...fields }),
  update: z.strictObject(fields),
} as const;

type BucketFieldsBody = z.infer<typeof BucketModel.update>;

/** The request's snake_case fields as the use case reads them. */
export function bucketInputOf(body: BucketFieldsBody): BucketInput {
  return {
    accessLevel: body.access_level,
    fileSizeLimit: body.file_size_limit,
    allowedMimeTypes: body.allowed_mime_types,
    corsOrigins: body.cors_origins,
  };
}

/** Whether a path's bucket name could name a bucket; one that cannot is not found, never looked up. */
export function isBucketName(name: string): boolean {
  return bucketName.safeParse(name).success;
}

/** The bucket a path names; one no bucket could take is not found, never looked up. */
export function bucketNameOf(routed: RoutedCall): string {
  const name = routed.params.name ?? "";
  if (!isBucketName(name)) throw new AppError("storage_bucket_not_found");
  return name;
}
