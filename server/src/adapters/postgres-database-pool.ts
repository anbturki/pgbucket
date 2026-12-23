import { Pool, type PoolConfig } from "pg";
import type {
  DatabasePool,
  DatabaseQuery,
  HeldConnection,
} from "../application/database-pool";
import { isLoopbackHost } from "../constants";

export interface DatabasePoolSettings {
  /** `postgres://user:password@host:port/database`. */
  readonly url: string;
  readonly poolSize: number;
  readonly connectTimeoutMs: number;
  readonly idleTimeoutMs: number;
  /** The CA the server is verified against; `null` uses the system's roots. */
  readonly ca: string | null;
  /** Hosts reached without TLS besides loopback, on a private network only; every other host is verified in full. */
  readonly plaintextHosts: readonly string[];
  readonly locks: { readonly size: number; readonly waitMs: number };
  readonly onError: (error: Error) => void;
}

const APPLICATION_NAME = "storage";
const LOCK_APPLICATION_NAME = "storage-locks";
const DEFAULT_PORT = 5432;
/** Whatever path the database or the login sets, nothing in `public` stands in for a built-in; `public` stays on it for the helpers an access rule calls by a bare name. */
const PIN_SEARCH_PATH = "set search_path to pg_catalog, public, pg_temp";
const POSTGRES_PROTOCOLS: readonly string[] = ["postgres:", "postgresql:"];

/** One transaction on one connection; a connection whose rollback failed is dropped, never handed to the next caller mid-transaction. */
async function transactionOn<T>(
  pool: Pool,
  work: (tx: DatabaseQuery) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("begin");
    const result = await work({
      query: (text, values) => client.query(text, [...values]),
    });
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch((failed: Error) => {
      broken = failed;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

async function heldOn(pool: Pool): Promise<HeldConnection> {
  const client = await pool.connect();
  return {
    query: (text, values) => client.query(text, [...values]),
    release: () => client.release(),
    discard: () => client.release(true),
  };
}

function tlsOf(host: string, settings: DatabasePoolSettings) {
  const isPlaintext =
    isLoopbackHost(host) || settings.plaintextHosts.includes(host);
  if (isPlaintext) return false;
  return {
    rejectUnauthorized: true,
    servername: host,
    ca: settings.ca ?? undefined,
  };
}

/** The URL's parts, its query left unread: `sslmode` in it could turn verification off without a word. */
function loginOf(settings: DatabasePoolSettings): PoolConfig {
  const url = new URL(settings.url);
  if (!POSTGRES_PROTOCOLS.includes(url.protocol)) {
    throw new Error("the database URL must start with postgres://");
  }
  return {
    host: url.hostname,
    port: url.port === "" ? DEFAULT_PORT : Number(url.port),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: tlsOf(url.hostname, settings),
    idleTimeoutMillis: settings.idleTimeoutMs,
    onConnect: async (client) => {
      await client.query(PIN_SEARCH_PATH);
    },
  };
}

/** The server's connections, and beside them the lock pool: a request holding an upload's lock keeps one of those, so locks never take a connection other calls wait for. */
export function createDatabasePool(
  settings: DatabasePoolSettings,
): DatabasePool {
  const login = loginOf(settings);
  const pool = new Pool({
    ...login,
    max: settings.poolSize,
    connectionTimeoutMillis: settings.connectTimeoutMs,
    application_name: APPLICATION_NAME,
  });
  const locks = new Pool({
    ...login,
    max: settings.locks.size,
    connectionTimeoutMillis: settings.locks.waitMs,
    application_name: LOCK_APPLICATION_NAME,
  });
  for (const each of [pool, locks]) {
    each.on("error", settings.onError);
    /** The pool listens only to idle connections, and an error nobody listens to ends the process. */
    each.on("connect", (client) => client.on("error", settings.onError));
  }
  return {
    query: (text, values) => pool.query(text, [...values]),
    transaction: (work) => transactionOn(pool, work),
    holdLockConnection: () => heldOn(locks),
    end: async () => {
      await Promise.all([pool.end(), locks.end()]);
    },
  };
}
