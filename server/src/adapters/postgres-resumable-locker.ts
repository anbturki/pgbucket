// The lock follows supabase/storage's `PgLocker` (src/storage/protocols/tus/postgres-locker.ts,
// commit be3cecb4): an advisory lock held for the request, tried again until a wait runs out;
// Apache License 2.0; changed: see NOTICE.
import { setTimeout as sleep } from "node:timers/promises";
import { ERRORS, type Lock, type Locker } from "@tus/utils";
import { z } from "zod";
import type {
  DatabasePool,
  DatabaseQuery,
  HeldConnection,
} from "../application/database-pool";
import { onlyRow } from "./postgres-rows";

export interface ResumableLockSettings {
  /** The longest a request waits for another holding the same upload, and for a lock connection. */
  readonly waitMs: number;
}

/** How often a waiting request asks again: supabase/storage asks every 500 ms. */
const RETRY_MS = 100;

/** Keeps these locks apart from the idempotency keys' in the same database. */
const LOCK_NAMESPACE = "resumable\n";

const LOCK_KEY = "pg_catalog.hashtextextended($1, 0)";
const TRY_LOCK = `select pg_catalog.pg_try_advisory_lock(${LOCK_KEY}) as "done"`;
const UNLOCK = `select pg_catalog.pg_advisory_unlock(${LOCK_KEY}) as "done"`;

const answer = z.object({ done: z.boolean() });

async function asked(
  connection: DatabaseQuery,
  text: string,
  name: string,
): Promise<boolean> {
  const { rows } = await connection.query(text, [name]);
  return answer.parse(onlyRow(rows)).done;
}

interface LockWait {
  readonly until: number;
  readonly signal: AbortSignal;
}

async function waitForLock(
  connection: DatabaseQuery,
  name: string,
  wait: LockWait,
): Promise<void> {
  while (!(await asked(connection, TRY_LOCK, name))) {
    const isOver = wait.signal.aborted || Date.now() >= wait.until;
    if (isOver) throw ERRORS.ERR_LOCK_TIMEOUT;
    await sleep(RETRY_MS);
  }
}

/** A lock connection, or the library's lock timeout once the wait passed with none free. */
async function lockConnectionOf(
  pool: DatabasePool,
  wait: LockWait,
): Promise<HeldConnection> {
  try {
    return await pool.holdLockConnection();
  } catch (error) {
    if (Date.now() >= wait.until) throw ERRORS.ERR_LOCK_TIMEOUT;
    throw error;
  }
}

/** One upload's lock: a session-level `pg_try_advisory_lock` on a connection of the lock pool, kept until `unlock` (or the request's end) gives it back; every replica sees the same lock. A connection whose unlock did not answer `true` is closed, so Postgres ends whatever its session held. */
class PostgresResumableLock implements Lock {
  private held: HeldConnection | null = null;

  constructor(
    private readonly pool: DatabasePool,
    private readonly name: string,
    private readonly settings: ResumableLockSettings,
  ) {}

  async lock(signal: AbortSignal): Promise<void> {
    const wait = { until: Date.now() + this.settings.waitMs, signal };
    const connection = await lockConnectionOf(this.pool, wait);
    try {
      await waitForLock(connection, this.name, wait);
    } catch (error) {
      connection.discard();
      throw error;
    }
    this.held = connection;
  }

  async unlock(): Promise<void> {
    const connection = this.held;
    if (connection === null) return;
    this.held = null;
    const unlocked = await asked(connection, UNLOCK, this.name).catch(
      () => false,
    );
    if (unlocked) connection.release();
    else connection.discard();
  }
}

/** `@tus/utils` `Locker` on the lock pool, so two requests on one upload never write at once, on any replica. */
export function createPostgresResumableLocker(
  pool: DatabasePool,
  settings: ResumableLockSettings,
): Locker {
  return {
    newLock: (id) =>
      new PostgresResumableLock(pool, `${LOCK_NAMESPACE}${id}`, settings),
  };
}
