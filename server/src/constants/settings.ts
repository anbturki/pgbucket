const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;
const DAY_SECONDS = 86_400;
const YEAR_SECONDS = 365 * DAY_SECONDS;

export interface NumberSetting {
  readonly variable: `STORAGE_${string}`;
  readonly fallback: number;
  readonly minimum: number;
  readonly maximum: number;
}

/** Limits a call is judged against. Part sizes keep S3's 5 MiB floor and 5 GiB ceiling; signed links keep SigV4's seven days. */
export const LIMIT_SETTINGS = {
  maxFileSizeBytes: {
    variable: "STORAGE_MAX_FILE_SIZE_BYTES",
    fallback: 50 * MIB,
    minimum: 1,
    maximum: 5 * TIB,
  },
  signedUrlDefaultTtlSeconds: {
    variable: "STORAGE_SIGNED_URL_DEFAULT_TTL_SECONDS",
    fallback: 900,
    minimum: 1,
    maximum: 7 * DAY_SECONDS,
  },
  signedUrlMaxTtlSeconds: {
    variable: "STORAGE_SIGNED_URL_MAX_TTL_SECONDS",
    fallback: 7 * DAY_SECONDS,
    minimum: 1,
    maximum: 7 * DAY_SECONDS,
  },
  uploadSessionTtlHours: {
    variable: "STORAGE_UPLOAD_SESSION_TTL_HOURS",
    fallback: 24,
    minimum: 1,
    maximum: 168,
  },
  multipartPartSizeBytes: {
    variable: "STORAGE_MULTIPART_PART_SIZE_BYTES",
    fallback: 16 * MIB,
    minimum: 5 * MIB,
    maximum: 5 * GIB,
  },
  cacheControlMaxAgeSeconds: {
    variable: "STORAGE_CACHE_CONTROL_MAX_AGE_SECONDS",
    fallback: YEAR_SECONDS,
    minimum: 1,
    maximum: YEAR_SECONDS,
  },
  userMetadataMaxBytes: {
    variable: "STORAGE_USER_METADATA_MAX_BYTES",
    fallback: 2 * 1024,
    minimum: 1,
    maximum: 8 * 1024,
  },
  userMetadataMaxKeys: {
    variable: "STORAGE_USER_METADATA_MAX_KEYS",
    fallback: 32,
    minimum: 1,
    maximum: 100,
  },
} as const satisfies { readonly [Name: string]: NumberSetting };

/** How the server itself runs. */
export const SERVER_SETTINGS = {
  port: {
    variable: "STORAGE_PORT",
    fallback: 3951,
    minimum: 1,
    maximum: 65_535,
  },
  databasePoolSize: {
    variable: "STORAGE_DATABASE_POOL_SIZE",
    fallback: 10,
    minimum: 1,
    maximum: 200,
  },
  databaseConnectTimeoutMs: {
    variable: "STORAGE_DATABASE_CONNECT_TIMEOUT_MS",
    fallback: 5_000,
    minimum: 1,
    maximum: 30_000,
  },
  databaseIdleTimeoutMs: {
    variable: "STORAGE_DATABASE_IDLE_TIMEOUT_MS",
    fallback: 30_000,
    minimum: 1,
    maximum: 600_000,
  },
  resumableLockPoolSize: {
    variable: "STORAGE_RESUMABLE_LOCK_POOL_SIZE",
    fallback: 4,
    minimum: 1,
    maximum: 100,
  },
  resumableLockWaitMs: {
    variable: "STORAGE_RESUMABLE_LOCK_WAIT_MS",
    fallback: 5_000,
    minimum: 100,
    maximum: 60_000,
  },
  jwksCacheSeconds: {
    variable: "STORAGE_JWKS_CACHE_SECONDS",
    fallback: 600,
    minimum: 1,
    maximum: DAY_SECONDS,
  },
  jwtLeewaySeconds: {
    variable: "STORAGE_JWT_LEEWAY_SECONDS",
    fallback: 5,
    minimum: 0,
    maximum: 300,
  },
  publicCacheSeconds: {
    variable: "STORAGE_PUBLIC_CACHE_SECONDS",
    fallback: 3_600,
    minimum: 1,
    maximum: YEAR_SECONDS,
  },
  idempotencyTtlSeconds: {
    variable: "STORAGE_IDEMPOTENCY_TTL_SECONDS",
    fallback: DAY_SECONDS,
    minimum: 1,
    maximum: 30 * DAY_SECONDS,
  },
  sweepIntervalMinutes: {
    variable: "STORAGE_SWEEP_INTERVAL_MINUTES",
    fallback: 60,
    minimum: 1,
    maximum: 1_440,
  },
  sweepGraceHours: {
    variable: "STORAGE_SWEEP_GRACE_HOURS",
    fallback: 168,
    minimum: 1,
    maximum: 8_760,
  },
} as const satisfies { readonly [Name: string]: NumberSetting };

export type LimitNumbers = {
  readonly [Name in keyof typeof LIMIT_SETTINGS]: number;
};

export type ServerNumbers = {
  readonly [Name in keyof typeof SERVER_SETTINGS]: number;
};

/** Every limit a call is judged against. */
export interface StorageSettings extends LimitNumbers {
  /** Media types an upload may carry, `type/subtype` or `type/*`; empty takes any. */
  readonly allowedMimeTypes: readonly string[];
  readonly publicBucketsAllowed: boolean;
}

/** A media type name is at most 127 characters each side (RFC 6838 section 4.2). */
export const MIME_TYPE_LIMITS = {
  maxAllowed: 100,
  maxLength: 255,
} as const;

export const BYTE_SWEEP = {
  keysPerPage: 1_000,
  rowsPerPass: 1_000,
} as const;

/** How long `/readyz` reuses the byte store's answer, so a burst of probes asks it once. */
export const READINESS_CACHE_SECONDS = 10;

/** A resumable request that sends no byte for this long is ended, so a client that vanished never keeps its upload locked. */
export const RESUMABLE_BODY_IDLE_SECONDS = 60;
