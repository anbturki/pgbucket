import { join } from "node:path";
import { createStorageServer } from "./composition";
import { LIMIT_SETTINGS } from "./constants";
import { loadStorageEnv } from "./env";
import { createLogger } from "./logger";
import { createServerErrorResponder } from "./problem-response";

/** Bun refuses a body past this before any route reads it; each route bounds its own, an upload from its `Content-Length` before any byte is read. */
const MAX_REQUEST_BODY_BYTES = LIMIT_SETTINGS.maxFileSizeBytes.maximum;
const MIGRATIONS_FOLDER = join(import.meta.dir, "..", "sql");
const UNKNOWN_ADDRESS = "";

const env = loadStorageEnv(process.env);
const logger = createLogger(env.logLevel);
const storage = await createStorageServer({
  env,
  migrationsFolder: MIGRATIONS_FOLDER,
  now: () => new Date(),
  newId: () => crypto.randomUUID(),
  logger,
});
const server = Bun.serve({
  port: env.numbers.port,
  maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  /** No bound on a slow upload: Bun's default closes a connection idle for 10 seconds, the byte store's wait included. */
  idleTimeout: 0,
  fetch: (request, bun) =>
    storage.handle(request, bun.requestIP(request)?.address ?? UNKNOWN_ADDRESS),
  error: createServerErrorResponder(logger),
});
logger.info({ port: server.port }, "listening");

async function stop(): Promise<void> {
  await server.stop();
  await storage.close();
  process.exit(0);
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);
