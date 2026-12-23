import { createBunContentHashing } from "./adapters/bun-content-hashing";
import { createConfiguredApiKeys } from "./adapters/configured-api-keys";
import { createJoseSignedUrlTokens } from "./adapters/jose-signed-url-tokens";
import { createJoseUserTokens } from "./adapters/jose-user-tokens";
import { createMimeMediaTypeCatalogue } from "./adapters/mime-media-type-catalogue";
import { createPostgresCallerRoles } from "./adapters/postgres-caller-roles";
import { createDatabasePool } from "./adapters/postgres-database-pool";
import { type Installation, migrate } from "./adapters/postgres-migrations";
import { createPostgresStorageTables } from "./adapters/postgres-storage-tables";
import { createBucketUseCases } from "./application/bucket-use-cases";
import { createByteStoreReadiness } from "./application/byte-store-readiness";
import { createByteSweep } from "./application/byte-sweep";
import type { CallerRoles } from "./application/caller-roles";
import type { DatabasePool } from "./application/database-pool";
import { createKeyedAnswers } from "./application/keyed-answers";
import type { MediaTypeCatalogue } from "./application/media-types";
import { createMultipartCompletion } from "./application/multipart-completion";
import { createMultipartSessions } from "./application/multipart-sessions";
import { createObjectChanges } from "./application/object-changes";
import { createObjectReads } from "./application/object-reads";
import { createObjectUploads } from "./application/object-uploads";
import { createPolicyTester } from "./application/policy-tester";
import { createPolicyUseCases } from "./application/policy-use-cases";
import { createSignedUrlUses } from "./application/signed-url-uses";
import { createSignedUrls } from "./application/signed-urls";
import type { StorageRoute } from "./application/storage-routes";
import { MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from "./application/time";
import type { UserTokens } from "./application/user-tokens";
import { byteKeyOf } from "./bytes/byte-key";
import type { ByteStore } from "./bytes/byte-store";
import { createS3ByteStore } from "./bytes/s3-byte-store";
import { READINESS_CACHE_SECONDS } from "./constants";
import type { StorageEnv } from "./env";
import { createBucketRoutes } from "./http/bucket-routes";
import { createListPages } from "./http/list-pages";
import { createMultipartRoutes } from "./http/multipart-routes";
import { createObjectChangeRoutes } from "./http/object-change-routes";
import { createObjectRoutes } from "./http/object-routes";
import { createPolicyRoutes } from "./http/policy-routes";
import { createSignedUrlRoutes } from "./http/signed-url-routes";
import { createStorageCors } from "./http/storage-cors";
import {
  createStorageHandler,
  RESTORE_AGAIN,
  type Readiness,
} from "./http/storage-handler";
import { createStoragePrincipals } from "./http/storage-principals";
import type { Logger } from "./logger";
import { resumableRoutesOf } from "./resumable-composition";

export interface StorageServerDeps {
  readonly env: StorageEnv;
  /** The folder holding the schema's `.sql` steps. */
  readonly migrationsFolder: string;
  readonly now: () => Date;
  readonly newId: () => string;
  readonly logger: Logger;
}

/** The deps with everything the database and the byte store add once they answer. */
export interface ServerParts extends StorageServerDeps {
  readonly pool: DatabasePool;
  readonly byteStore: ByteStore;
  readonly installation: Installation;
}

function typeOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function poolOf({ env, logger }: StorageServerDeps): DatabasePool {
  const { numbers } = env;
  return createDatabasePool({
    url: env.databaseUrl,
    poolSize: numbers.databasePoolSize,
    connectTimeoutMs: numbers.databaseConnectTimeoutMs,
    idleTimeoutMs: numbers.databaseIdleTimeoutMs,
    ca: env.databaseCa,
    plaintextHosts: env.plaintextHosts,
    locks: {
      size: numbers.resumableLockPoolSize,
      waitMs: numbers.resumableLockWaitMs,
    },
    onError: (error) =>
      logger.warn({ type: typeOf(error) }, "a database connection failed"),
  });
}

function userTokensOf({ env }: StorageServerDeps): UserTokens | null {
  if (env.userTokens === null) return null;
  return createJoseUserTokens({
    ...env.userTokens,
    leewaySeconds: env.numbers.jwtLeewaySeconds,
    jwksCacheSeconds: env.numbers.jwksCacheSeconds,
    plaintextHosts: env.plaintextHosts,
  });
}

function readinessOf(
  parts: ServerParts,
  callerRoles: CallerRoles,
): () => Promise<Readiness> {
  const { byteStore, now, logger } = parts;
  const isByteStoreReady = createByteStoreReadiness({
    byteStore,
    lifeMs: READINESS_CACHE_SECONDS * MS_PER_SECOND,
    now,
    onNotPassing: ({ status, output }) =>
      logger.warn({ status, output }, "the byte store did not pass its check"),
  });
  return async () => {
    const [fault, isStoreReady] = await Promise.all([
      callerRoles.check().catch(() => null),
      isByteStoreReady(),
    ]);
    if (fault === null) return { ready: false, run: [], restoreAgain: false };
    const { run, restoreAgain } = fault;
    return { ready: isStoreReady && !run.length && !restoreAgain, ...fault };
  };
}

async function repairCallerRoles(
  callerRoles: CallerRoles,
  logger: Logger,
): Promise<void> {
  await callerRoles.repair();
  const { run, restoreAgain } = await callerRoles.check();
  if (run.length) {
    logger.error(
      { run },
      "users' calls fail until an administrator runs these statements on the database",
    );
  }
  if (restoreAgain) logger.error(RESTORE_AGAIN);
}

/** A type the catalogue does not hold could never be uploaded, so it is a mistake in the settings. */
function refuseUnknownTypes(
  catalogue: MediaTypeCatalogue,
  types: readonly string[],
): void {
  const unknown = types.filter((type) => !catalogue.has(type));
  if (!unknown.length) return;
  throw new Error(
    `STORAGE_ALLOWED_MIME_TYPES: unknown media type ${unknown.join(", ")}`,
  );
}

/** Order matters where patterns overlap: signed URLs come before the objects routes, whose `:bucket` would take `sign` and `upload`. */
function routesOf(parts: ServerParts): readonly StorageRoute[] {
  const { env, now, newId, byteStore, installation } = parts;
  const tables = createPostgresStorageTables;
  const catalogue = createMimeMediaTypeCatalogue();
  refuseUnknownTypes(catalogue, env.settings.allowedMimeTypes);
  const hashing = createBunContentHashing();
  const pages = createListPages(hashing);
  const ttlSeconds = env.numbers.idempotencyTtlSeconds;
  const keyed = createKeyedAnswers({ tables, now, ttlSeconds });
  const mutations = { keyed, hashing };
  const newByteKey = () => byteKeyOf(installation.id, newId());
  const uploads = createObjectUploads({
    tables,
    catalogue,
    byteStore,
    hashing,
    keyed,
    newByteKey,
  });
  const reads = createObjectReads({ tables, byteStore });
  const tokens = createJoseSignedUrlTokens();
  const multipart = { tables, byteStore, uploads, now };
  return [
    ...resumableRoutesOf(parts, { tables, catalogue, uploads, newByteKey }),
    ...createMultipartRoutes({
      ...mutations,
      sessions: createMultipartSessions(multipart),
      completion: createMultipartCompletion({ ...multipart, catalogue }),
      pages,
    }),
    ...createSignedUrlRoutes({
      ...mutations,
      publicUrl: env.publicUrl,
      signing: createSignedUrls({ tables, tokens, uploads, now, newId }),
      uses: createSignedUrlUses({ tables, tokens, uploads, reads, now }),
    }),
    ...createPolicyRoutes({
      policies: createPolicyUseCases({ tables, now, newId }),
      tester: createPolicyTester({ tables, newByteKey }),
      ...mutations,
      pages,
    }),
    ...createBucketRoutes({
      ...mutations,
      buckets: createBucketUseCases({ tables, catalogue, now }),
      pages,
    }),
    ...createObjectChangeRoutes({
      ...mutations,
      changes: createObjectChanges({ tables, catalogue }),
    }),
    ...createObjectRoutes({
      uploads,
      reads,
      pages,
      publicCacheSeconds: env.numbers.publicCacheSeconds,
    }),
  ];
}

/** The sweep on its interval, never two passes of this server at once. */
function startSweep(parts: ServerParts) {
  const { env, logger, installation } = parts;
  const intervalMs = env.numbers.sweepIntervalMinutes * MS_PER_MINUTE;
  const sweep = createByteSweep({
    ...parts,
    tables: createPostgresStorageTables,
    installationId: installation.id,
    intervalMs,
    graceMs: env.numbers.sweepGraceHours * MS_PER_HOUR,
    dryRun: env.sweepDryRun,
  });
  let running: Promise<void> | null = null;
  async function pass(): Promise<void> {
    try {
      const result = await sweep();
      if (result === null) return;
      logger.info({ ...result, dryRun: env.sweepDryRun }, "sweep finished");
    } catch (error) {
      logger.warn({ type: typeOf(error) }, "sweep failed");
    } finally {
      running = null;
    }
  }
  const timer = setInterval(() => {
    running ??= pass();
  }, intervalMs);
  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}

/** The one place adapters are chosen. Resolves only once the database is migrated, so a server that cannot work never listens. */
export async function createStorageServer(deps: StorageServerDeps) {
  const { env, now, newId, logger } = deps;
  const pool = poolOf(deps);
  const installation = await migrate(pool, deps.migrationsFolder);
  const callerRoles = createPostgresCallerRoles(pool);
  await repairCallerRoles(callerRoles, logger);
  const byteStore = createS3ByteStore({ ...env.s3, logger });
  const parts: ServerParts = { ...deps, pool, installation, byteStore };
  const routes = routesOf(parts);
  const tables = createPostgresStorageTables;
  const handle = createStorageHandler({
    pool,
    settings: env.settings,
    login: installation.login,
    publicUrl: env.publicUrl,
    principals: createStoragePrincipals({
      apiKeys: createConfiguredApiKeys(env.apiKeys),
      userTokens: userTokensOf(deps),
      now,
      logger,
    }),
    routes,
    cors: createStorageCors({ pool, routes, tables }),
    readiness: readinessOf(parts, callerRoles),
    now,
    newId,
    logger,
  });
  const sweep = startSweep(parts);
  return {
    handle,
    async close() {
      await sweep.stop();
      await pool.end();
    },
  };
}
