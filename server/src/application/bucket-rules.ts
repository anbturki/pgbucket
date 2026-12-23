import {
  STORAGE_BUCKET_ACCESS_LEVEL,
  STORAGE_RESERVED_BUCKET_NAMES,
  type StorageBucketAccessLevel,
  type StorageSettings,
} from "../constants";
import { AppError } from "../errors";
import {
  isAdmitted,
  type MediaTypeCatalogue,
  parseMediaType,
} from "./media-types";
import { isAdmin, type StoragePrincipal } from "./principal";
import type { BucketFields } from "./storage-tables";

/** A bucket's fields as a request names them; an absent field keeps its value (or its default on create), `null` clears a limit. */
export interface BucketInput {
  readonly accessLevel?: StorageBucketAccessLevel;
  readonly fileSizeLimit?: number | null;
  readonly allowedMimeTypes?: readonly string[] | null;
  readonly corsOrigins?: readonly string[] | null;
}

export interface BucketRuleContext {
  readonly settings: StorageSettings;
  readonly principal: StoragePrincipal;
  readonly catalogue: MediaTypeCatalogue;
}

const DEFAULT_FIELDS: BucketFields = {
  accessLevel: STORAGE_BUCKET_ACCESS_LEVEL.private,
  fileSizeLimit: null,
  allowedMimeTypes: [],
  corsOrigins: [],
};

const WEB_PROTOCOLS = new Set(["https:", "http:"]);

function pointerRefusal(field: string, index: number): AppError {
  return new AppError("unprocessable", {
    extensions: { pointer: `#/${field}/${index}` },
  });
}

export function refuseReservedName(name: string): void {
  const reserved: readonly string[] = STORAGE_RESERVED_BUCKET_NAMES;
  if (reserved.includes(name)) throw new AppError("storage_name_invalid");
}

/** Each type known to the catalogue (a type or a `type/*` group), normalised, once, and within the server's own allowed types. */
function mediaTypesOf(
  types: readonly string[],
  { settings, catalogue }: BucketRuleContext,
): readonly string[] {
  const normalised = new Set<string>();
  types.forEach((text, index) => {
    const type = parseMediaType(text, true);
    if (type === null || !catalogue.has(type)) {
      throw pointerRefusal("allowed_mime_types", index);
    }
    if (!isAdmitted(type, settings.allowedMimeTypes)) {
      throw new AppError("storage_bucket_limit_above_settings");
    }
    normalised.add(type);
  });
  return [...normalised];
}

function urlOf(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** An origin as a browser sends it, in its serialised form (RFC 6454 section 6.2): a web scheme and a host, no path, query, fragment or credentials. */
function originsOf(origins: readonly string[]): readonly string[] {
  return origins.map((text, index) => {
    const url = urlOf(text);
    const isOrigin =
      url !== null && WEB_PROTOCOLS.has(url.protocol) && url.origin === text;
    if (!isOrigin) throw pointerRefusal("cors_origins", index);
    return url.origin;
  });
}

function sizeLimitOf(
  limit: number | null,
  settings: StorageSettings,
): number | null {
  if (limit !== null && limit > settings.maxFileSizeBytes) {
    throw new AppError("storage_bucket_limit_above_settings");
  }
  return limit;
}

/** A public bucket needs a secret key and settings that allow one. */
function refusePublic(
  level: StorageBucketAccessLevel,
  { settings, principal }: BucketRuleContext,
): void {
  if (level !== STORAGE_BUCKET_ACCESS_LEVEL.publicRead) return;
  if (!settings.publicBucketsAllowed) {
    throw new AppError("storage_public_buckets_not_allowed");
  }
  if (!isAdmin(principal)) throw new AppError("forbidden");
}

/** The fields a request sets, judged against the server's settings: a bucket may only narrow them. */
export function bucketChangeOf(
  input: BucketInput,
  context: BucketRuleContext,
): Partial<BucketFields> {
  const change: {
    -readonly [Field in keyof BucketFields]?: BucketFields[Field];
  } = {};
  if (input.accessLevel !== undefined) {
    refusePublic(input.accessLevel, context);
    change.accessLevel = input.accessLevel;
  }
  if (input.fileSizeLimit !== undefined) {
    change.fileSizeLimit = sizeLimitOf(input.fileSizeLimit, context.settings);
  }
  if (input.allowedMimeTypes !== undefined) {
    change.allowedMimeTypes = mediaTypesOf(
      input.allowedMimeTypes ?? [],
      context,
    );
  }
  if (input.corsOrigins !== undefined) {
    change.corsOrigins = originsOf(input.corsOrigins ?? []);
  }
  return change;
}

/** A new bucket's fields: the request's, each judged, over the defaults. */
export function newBucketFieldsOf(
  input: BucketInput,
  context: BucketRuleContext,
): BucketFields {
  return { ...DEFAULT_FIELDS, ...bucketChangeOf(input, context) };
}
