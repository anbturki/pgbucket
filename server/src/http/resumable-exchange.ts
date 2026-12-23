import type { DatabasePool } from "../application/database-pool";
import type {
  ResumableUpload,
  ResumableUploadWrite,
} from "../application/resumable-rows";
import type { StorageCall } from "../application/storage-call";

/** One TUS request as the server admitted it, read back by the library's hooks through the request they are handed. */
export interface ResumableExchange {
  readonly call: StorageCall;
  readonly pool: DatabasePool;
  /** The byte key the path names; `null` on creation. */
  readonly byteKey: string | null;
  /** The upload's row as this request made or reached it. */
  upload: ResumableUpload | ResumableUploadWrite | null;
  /** The first failure a hook or the byte store raised, answered as a problem document. */
  failure: unknown;
}

/** Each request in flight and its exchange: `@tus/server` hands every hook the very `Request` given to `handleWeb` (2.4.7 `dist/server.js` `handler`). */
export function createResumableExchanges() {
  const exchanges = new WeakMap<Request, ResumableExchange>();
  return {
    open(request: Request, exchange: ResumableExchange): void {
      exchanges.set(request, exchange);
    },
    of(request: Request): ResumableExchange {
      const exchange = exchanges.get(request);
      if (exchange === undefined) throw new Error("no exchange for request");
      return exchange;
    },
  };
}

export type ResumableExchanges = ReturnType<typeof createResumableExchanges>;
