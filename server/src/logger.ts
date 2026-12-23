import pino, { type DestinationStream } from "pino";
import type { LogLevel } from "./constants";

/**
 * JSON lines on stdout, built once at the entry and injected. Never a pino
 * `transport` under Bun: it runs in a worker thread whose module resolution
 * does not survive `bun build`. The redaction list is a backstop: no call
 * site logs a token, a key, a password or a row.
 */
export function createLogger(level: LogLevel, destination?: DestinationStream) {
  return pino(
    {
      level,
      redact: ["*.authorization", "*.token", "*.secret", "*.password"],
    },
    destination,
  );
}

export type Logger = ReturnType<typeof createLogger>;
