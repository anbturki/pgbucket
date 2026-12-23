import { readFileSync } from "node:fs";
import { z } from "zod";
import type { ConfiguredKey } from "./adapters/configured-api-keys";
import type { JoseUserTokensConfig } from "./adapters/jose-user-tokens";
import { parseMediaType } from "./application/media-types";
import type { S3ByteStoreSettings } from "./bytes/s3-byte-store-settings";
import {
  DEFAULT_LOG_LEVEL,
  KEY_KIND,
  type KeyKind,
  LIMIT_SETTINGS,
  type LimitNumbers,
  LOG_LEVELS,
  type LogLevel,
  MIME_TYPE_LIMITS,
  type NumberSetting,
  SERVER_SETTINGS,
  type ServerNumbers,
  STORAGE_BYTE_STORE_CAPABILITIES,
  STORAGE_BYTE_STORE_CAPABILITY,
  type StorageSettings,
} from "./constants";
import { type SecretSource, secretOf } from "./secret-file";

const LIST_SEPARATOR = ",";
const KEY_SEPARATOR = "=";
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** 128 bits as hex: a key guessed offline from nothing but its length must stay out of reach. */
const MIN_KEY_LENGTH = 32;

const SECRET = {
  secretKeys: "STORAGE_SECRET_KEYS",
  publishableKeys: "STORAGE_PUBLISHABLE_KEYS",
  jwtSecret: "STORAGE_JWT_SECRET",
  databaseUrl: "STORAGE_DATABASE_URL",
  s3SecretAccessKey: "STORAGE_S3_SECRET_ACCESS_KEY",
  s3AccessKeyId: "STORAGE_S3_ACCESS_KEY_ID",
} as const;

const list = z
  .string()
  .default("")
  .transform((text) =>
    text
      .split(LIST_SEPARATOR)
      .map((each) => each.trim())
      .filter((each) => each !== ""),
  );
const flag = (fallback: boolean) =>
  z.stringbool({ truthy: ["true"], falsy: ["false"] }).default(fallback);
const required = z.string().min(1);
const optional = z.string().min(1).optional();
const origin = z.url().transform((text) => text.replace(/\/+$/, ""));

const mediaType = z.string().transform((text, context) => {
  const parsed = parseMediaType(text, true);
  if (parsed !== null) return parsed;
  context.addIssue(`${text} is not a media type`);
  return z.NEVER;
});

const envSchema = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default(DEFAULT_LOG_LEVEL),
  STORAGE_PUBLIC_URL: origin,
  [SECRET.databaseUrl]: required,
  STORAGE_DATABASE_CA_FILE: optional,
  STORAGE_PLAINTEXT_HOSTS: list,
  [SECRET.secretKeys]: list,
  [SECRET.publishableKeys]: list,
  [SECRET.jwtSecret]: optional,
  STORAGE_JWKS_URL: optional,
  STORAGE_JWT_ISSUER: optional,
  STORAGE_JWT_AUDIENCE: optional,
  STORAGE_S3_BUCKET: required,
  STORAGE_S3_REGION: required,
  [SECRET.s3AccessKeyId]: required,
  [SECRET.s3SecretAccessKey]: required,
  STORAGE_S3_ENDPOINT: optional,
  STORAGE_S3_PUBLIC_ENDPOINT: optional,
  STORAGE_S3_PREFIX: z.string().default(""),
  STORAGE_S3_FORCE_PATH_STYLE: flag(false),
  STORAGE_S3_CAPABILITIES: list
    .pipe(z.array(z.enum(STORAGE_BYTE_STORE_CAPABILITIES)))
    .transform((named) => (named.length ? named : DEFAULT_CAPABILITIES)),
  STORAGE_ALLOWED_MIME_TYPES: list.pipe(
    z.array(mediaType).max(MIME_TYPE_LIMITS.maxAllowed),
  ),
  STORAGE_PUBLIC_BUCKETS_ALLOWED: flag(true),
  STORAGE_SWEEP_DRY_RUN: flag(false),
});

const DEFAULT_CAPABILITIES = [
  STORAGE_BYTE_STORE_CAPABILITY.conditionalWrites,
  STORAGE_BYTE_STORE_CAPABILITY.tusDataStore,
];

type ParsedEnv = z.infer<typeof envSchema>;

export interface StorageEnv {
  readonly logLevel: LogLevel;
  readonly publicUrl: string;
  readonly databaseUrl: string;
  /** The CA file's text, read once here; `null` without one. */
  readonly databaseCa: string | null;
  readonly plaintextHosts: readonly string[];
  readonly apiKeys: readonly ConfiguredKey[];
  /** `null`: every user token is refused. */
  readonly userTokens: Pick<
    JoseUserTokensConfig,
    "keys" | "issuer" | "audience"
  > | null;
  readonly s3: S3ByteStoreSettings;
  readonly settings: StorageSettings;
  readonly numbers: ServerNumbers;
  readonly sweepDryRun: boolean;
}

function numberOf(source: SecretSource, setting: NumberSetting): number {
  const schema = z.coerce
    .number({ error: `${setting.variable} must be a number` })
    .int(`${setting.variable} must be a whole number`)
    .min(
      setting.minimum,
      `${setting.variable} must be at least ${setting.minimum}`,
    )
    .max(
      setting.maximum,
      `${setting.variable} must be at most ${setting.maximum}`,
    )
    .default(setting.fallback);
  return schema.parse(source[setting.variable]);
}

function limitsOf(source: SecretSource): LimitNumbers {
  const of = (name: keyof LimitNumbers) =>
    numberOf(source, LIMIT_SETTINGS[name]);
  return {
    maxFileSizeBytes: of("maxFileSizeBytes"),
    signedUrlDefaultTtlSeconds: of("signedUrlDefaultTtlSeconds"),
    signedUrlMaxTtlSeconds: of("signedUrlMaxTtlSeconds"),
    uploadSessionTtlHours: of("uploadSessionTtlHours"),
    multipartPartSizeBytes: of("multipartPartSizeBytes"),
    cacheControlMaxAgeSeconds: of("cacheControlMaxAgeSeconds"),
    userMetadataMaxBytes: of("userMetadataMaxBytes"),
    userMetadataMaxKeys: of("userMetadataMaxKeys"),
  };
}

function serverNumbersOf(source: SecretSource): ServerNumbers {
  const of = (name: keyof ServerNumbers) =>
    numberOf(source, SERVER_SETTINGS[name]);
  return {
    port: of("port"),
    databasePoolSize: of("databasePoolSize"),
    databaseConnectTimeoutMs: of("databaseConnectTimeoutMs"),
    databaseIdleTimeoutMs: of("databaseIdleTimeoutMs"),
    resumableLockPoolSize: of("resumableLockPoolSize"),
    resumableLockWaitMs: of("resumableLockWaitMs"),
    jwksCacheSeconds: of("jwksCacheSeconds"),
    jwtLeewaySeconds: of("jwtLeewaySeconds"),
    publicCacheSeconds: of("publicCacheSeconds"),
    idempotencyTtlSeconds: of("idempotencyTtlSeconds"),
    sweepIntervalMinutes: of("sweepIntervalMinutes"),
    sweepGraceHours: of("sweepGraceHours"),
  };
}

/** Each refusal names the variable and the key's place in it, never its text. */
function keysOf(
  entries: readonly string[],
  kind: KeyKind,
  variable: string,
): readonly ConfiguredKey[] {
  return entries.map((entry, at) => {
    const split = entry.indexOf(KEY_SEPARATOR);
    const name = entry.slice(0, Math.max(split, 0));
    const text = entry.slice(split + 1);
    if (!KEY_NAME.test(name)) {
      throw new Error(`${variable}: entry ${at + 1} is not written name=key`);
    }
    if (text.length < MIN_KEY_LENGTH) {
      throw new Error(
        `${variable}: the key named ${name} is shorter than ${MIN_KEY_LENGTH} characters`,
      );
    }
    return { name, kind, text };
  });
}

function apiKeysOf(parsed: ParsedEnv): readonly ConfiguredKey[] {
  const secret = keysOf(
    parsed[SECRET.secretKeys],
    KEY_KIND.secret,
    SECRET.secretKeys,
  );
  if (!secret.length) {
    throw new Error(`${SECRET.secretKeys} must hold at least one name=key`);
  }
  const publishable = keysOf(
    parsed[SECRET.publishableKeys],
    KEY_KIND.publishable,
    SECRET.publishableKeys,
  );
  const keys = [...secret, ...publishable];
  const isUnique = (values: readonly string[]) =>
    new Set(values).size === values.length;
  const areDistinct =
    isUnique(keys.map(({ name }) => name)) &&
    isUnique(keys.map(({ text }) => text));
  if (!areDistinct) {
    throw new Error(
      `${SECRET.secretKeys} and ${SECRET.publishableKeys} must not repeat a name or a key`,
    );
  }
  return keys;
}

function userTokensOf(parsed: ParsedEnv): StorageEnv["userTokens"] {
  const secret = parsed[SECRET.jwtSecret];
  const jwksUrl = parsed.STORAGE_JWKS_URL;
  if (secret !== undefined && jwksUrl !== undefined) {
    throw new Error(`set one of ${SECRET.jwtSecret} and STORAGE_JWKS_URL`);
  }
  const checks = {
    issuer: parsed.STORAGE_JWT_ISSUER ?? null,
    audience: parsed.STORAGE_JWT_AUDIENCE ?? null,
  };
  if (secret !== undefined) return { keys: { secret }, ...checks };
  if (jwksUrl !== undefined) return { keys: { jwksUrl }, ...checks };
  return null;
}

function s3Of(parsed: ParsedEnv): S3ByteStoreSettings {
  return {
    bucket: parsed.STORAGE_S3_BUCKET,
    region: parsed.STORAGE_S3_REGION,
    credentials: {
      accessKeyId: parsed[SECRET.s3AccessKeyId],
      secretAccessKey: parsed[SECRET.s3SecretAccessKey],
    },
    prefix: parsed.STORAGE_S3_PREFIX,
    endpoint: parsed.STORAGE_S3_ENDPOINT,
    presignEndpoint: parsed.STORAGE_S3_PUBLIC_ENDPOINT,
    forcePathStyle: parsed.STORAGE_S3_FORCE_PATH_STYLE,
    plaintextHosts: parsed.STORAGE_PLAINTEXT_HOSTS,
    capabilities: parsed.STORAGE_S3_CAPABILITIES,
  };
}

function settingsOf(source: SecretSource, parsed: ParsedEnv): StorageSettings {
  const limits = limitsOf(source);
  if (limits.signedUrlDefaultTtlSeconds > limits.signedUrlMaxTtlSeconds) {
    throw new Error(
      `${LIMIT_SETTINGS.signedUrlDefaultTtlSeconds.variable} must be at most ${LIMIT_SETTINGS.signedUrlMaxTtlSeconds.variable}`,
    );
  }
  return {
    ...limits,
    allowedMimeTypes: parsed.STORAGE_ALLOWED_MIME_TYPES,
    publicBucketsAllowed: parsed.STORAGE_PUBLIC_BUCKETS_ALLOWED,
  };
}

/** An empty variable reads as unset, as Compose passes one it has no value for; each secret is also read from the file `<NAME>_FILE` names. */
function sourceOf(given: SecretSource): SecretSource {
  const source: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(given)) {
    if (value !== "") source[name] = value;
  }
  for (const name of Object.values(SECRET)) {
    source[name] = secretOf(source, name);
  }
  return source;
}

/** The server's settings, read once at its entry. */
export function loadStorageEnv(given: SecretSource): StorageEnv {
  const source = sourceOf(given);
  const parsed = envSchema.parse(source);
  const caFile = parsed.STORAGE_DATABASE_CA_FILE;
  return {
    logLevel: parsed.LOG_LEVEL,
    publicUrl: parsed.STORAGE_PUBLIC_URL,
    databaseUrl: parsed[SECRET.databaseUrl],
    databaseCa: caFile === undefined ? null : readFileSync(caFile, "utf8"),
    plaintextHosts: parsed.STORAGE_PLAINTEXT_HOSTS,
    apiKeys: apiKeysOf(parsed),
    userTokens: userTokensOf(parsed),
    s3: s3Of(parsed),
    settings: settingsOf(source, parsed),
    numbers: serverNumbersOf(source),
    sweepDryRun: parsed.STORAGE_SWEEP_DRY_RUN,
  };
}
