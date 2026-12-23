import type { ByteListPage, ByteStore } from "../bytes/byte-store";
import { BYTE_SWEEP, LIMIT_SETTINGS } from "../constants";
import type { DatabasePool } from "./database-pool";
import type { StorageTablesOf } from "./storage-tables";
import { MS_PER_HOUR } from "./time";
import { sweepStaleSessions } from "./upload-session-sweep";

export interface ByteSweepDeps {
  readonly tables: StorageTablesOf;
  readonly pool: DatabasePool;
  readonly byteStore: ByteStore;
  readonly installationId: string;
  readonly intervalMs: number;
  /** How long bytes stay after a pass first finds no row naming them. */
  readonly graceMs: number;
  readonly dryRun: boolean;
  readonly now: () => Date;
}

/** What a pass freed, or in a dry run all that is due, which can take more than one pass. */
export interface SweepResult {
  /** Unfinished uploads past their life. */
  readonly uploadsExpired: number;
  readonly bytesDeleted: number;
  readonly uploadsAborted: number;
  readonly leftoversDeleted: number;
}

/** No session row outlives this, whatever the settings were when it was made. */
const LONGEST_SESSION_MS =
  LIMIT_SETTINGS.uploadSessionTtlHours.maximum * MS_PER_HOUR;

async function* pagesOf<Item>(
  list: (cursor: string | null) => Promise<ByteListPage<Item>>,
): AsyncGenerator<readonly Item[]> {
  let cursor: string | null = null;
  do {
    const page: ByteListPage<Item> = await list(cursor);
    yield page.items;
    cursor = page.nextCursor;
  } while (cursor !== null);
}

/** Deleting a file drops its row alone, and a failed write may leave bytes no row names: both are freed here, once unnamed for the whole grace. */
async function sweepBytes(deps: ByteSweepDeps): Promise<number> {
  const { byteStore, installationId, pool, tables } = deps;
  const unnamedBefore = new Date(deps.now().getTime() - deps.graceMs);
  let deleted = 0;
  const pages = pagesOf((cursor) =>
    byteStore.listKeys(installationId, {
      cursor,
      limit: BYTE_SWEEP.keysPerPage,
    }),
  );
  for await (const page of pages) {
    const keys = page.map(({ key }) => key);
    const due = await pool.transaction((tx) =>
      tables(tx).sweep.markUnnamed(keys, deps.now(), unnamedBefore),
    );
    deleted += due.length;
    if (deps.dryRun) continue;
    for (const key of due) await byteStore.delete(key);
    await tables(pool).sweep.unmark(due);
  }
  return deleted;
}

async function abortUploads(deps: ByteSweepDeps): Promise<number> {
  const { byteStore, installationId } = deps;
  const startedBefore = deps.now().getTime() - LONGEST_SESSION_MS;
  let aborted = 0;
  const pages = pagesOf((cursor) =>
    byteStore.listMultipartUploads(installationId, {
      cursor,
      limit: BYTE_SWEEP.keysPerPage,
    }),
  );
  for await (const page of pages) {
    for (const upload of page) {
      if (upload.initiatedAt.getTime() >= startedBefore) continue;
      aborted += 1;
      if (!deps.dryRun) await byteStore.abortMultipart(upload);
    }
  }
  return aborted;
}

async function deleteLeftovers(deps: ByteSweepDeps): Promise<number> {
  const { resumable } = deps.byteStore;
  if (resumable === undefined) return 0;
  const writtenBefore = deps.now().getTime() - LONGEST_SESSION_MS;
  let deleted = 0;
  const pages = pagesOf((cursor) =>
    resumable.listLeftovers(deps.installationId, {
      cursor,
      limit: BYTE_SWEEP.keysPerPage,
    }),
  );
  for await (const page of pages) {
    for (const leftover of page) {
      if (leftover.lastModified.getTime() >= writtenBefore) continue;
      deleted += 1;
      if (!deps.dryRun) await resumable.deleteLeftover(leftover);
    }
  }
  return deleted;
}

async function dropExpiredRows(deps: ByteSweepDeps): Promise<number> {
  return deps.pool.transaction(async (tx) => {
    const tables = deps.tables(tx);
    const sessions = await sweepStaleSessions(deps, tx);
    const resumable = await tables.resumableUploads.deleteStale(
      deps.now(),
      BYTE_SWEEP.rowsPerPass,
    );
    await tables.idempotency.deleteExpired(deps.now(), BYTE_SWEEP.rowsPerPass);
    return sessions + resumable;
  });
}

async function countExpiredUploads(deps: ByteSweepDeps): Promise<number> {
  const { resumableUploads, uploadSessions } = deps.tables(deps.pool);
  const now = deps.now();
  const counts = await Promise.all([
    uploadSessions.countStale(now),
    resumableUploads.countStale(now),
  ]);
  return counts[0] + counts[1];
}

/** One pass, `null` when another server already ran the interval's. */
export function createByteSweep(deps: ByteSweepDeps) {
  return async function sweep(): Promise<SweepResult | null> {
    const now = deps.now();
    const next = new Date(now.getTime() + deps.intervalMs);
    const isOurs = await deps.tables(deps.pool).sweep.claim(now, next);
    if (!isOurs) return null;
    const uploadsExpired = deps.dryRun
      ? await countExpiredUploads(deps)
      : await dropExpiredRows(deps);
    return {
      uploadsExpired,
      bytesDeleted: await sweepBytes(deps),
      uploadsAborted: await abortUploads(deps),
      leftoversDeleted: await deleteLeftovers(deps),
    };
  };
}
