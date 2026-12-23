import { createPostgresResumableLocker } from "./adapters/postgres-resumable-locker";
import type { MediaTypeCatalogue } from "./application/media-types";
import type { ObjectUploads } from "./application/object-uploads";
import { createResumableLifecycle } from "./application/resumable-lifecycle";
import type { StorageRoute } from "./application/storage-routes";
import type { StorageTablesOf } from "./application/storage-tables";
import type { ServerParts } from "./composition";
import { createResumableExchanges } from "./http/resumable-exchange";
import { createResumableRoutes, RESUMABLE_PATH } from "./http/resumable-routes";
import { createResumableServer } from "./http/resumable-server";

/** What the other upload routes already built, shared with the resumable ones. */
export interface ResumableParts {
  readonly tables: StorageTablesOf;
  readonly catalogue: MediaTypeCatalogue;
  readonly uploads: Pick<ObjectUploads, "admittedWrite">;
  readonly newByteKey: () => string;
}

/** The TUS routes where the byte store serves resumable uploads; none otherwise, so `/upload/resumable` is not found. */
export function resumableRoutesOf(
  parts: ServerParts,
  shared: ResumableParts,
): readonly StorageRoute[] {
  const { env, byteStore, now, logger, installation } = parts;
  if (byteStore.resumable === undefined) return [];
  const dataStore = byteStore.resumable.dataStore({
    partSizeBytes: env.settings.multipartPartSizeBytes,
  });
  const lifecycle = createResumableLifecycle({ ...shared, byteStore, now });
  const exchanges = createResumableExchanges();
  const lock = { waitMs: env.numbers.resumableLockWaitMs };
  const server = createResumableServer({
    dataStore,
    lifecycle,
    exchanges,
    lockerOf: (pool) => createPostgresResumableLocker(pool, lock),
    newByteKey: shared.newByteKey,
    path: RESUMABLE_PATH,
  });
  return createResumableRoutes({
    server,
    lifecycle,
    exchanges,
    logger,
    installationId: installation.id,
  });
}
