import { StorageApiError } from "./api-error";
import type { ResumableSession } from "./resumable-transport";

const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR_MIN = 500;

export interface SendContext {
  readonly signal: AbortSignal;
  readonly retries: number;
  readonly retryDelayMs: number;
}

/** A send lost on the way, or refused for now (5xx, 429), may succeed again; any other refusal (403, 413, another 4xx) will not. */
function isRetryable(failure: unknown): boolean {
  if (!(failure instanceof StorageApiError)) return true;
  const isServerError = failure.status >= SERVER_ERROR_MIN;
  return isServerError || failure.status === TOO_MANY_REQUESTS;
}

/** The wait before try `attempt + 1`: the server's `Retry-After` when it named one, else the delay doubled per try. */
function delayBefore(failure: unknown, attempt: number, baseMs: number) {
  const retryAfter =
    failure instanceof StorageApiError ? failure.retryAfter : null;
  if (retryAfter !== null)
    return Math.max(retryAfter.getTime() - Date.now(), 0);
  return baseMs * 2 ** attempt;
}

/** Waits `ms`, or rejects at once when the caller stops the upload. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Sends one chunk, again up to `retries` times after a retryable failure, waiting longer each time; a stop asked by the caller is never retried. */
export async function sendChunk(
  session: ResumableSession,
  index: number,
  file: Blob,
  context: SendContext,
): Promise<number> {
  const range = session.chunks[index];
  if (range === undefined) throw new RangeError(`no chunk ${index}`);
  const bytes = file.slice(range.start, range.end);
  for (let attempt = 0; ; attempt += 1) {
    try {
      await session.send(index, bytes, context.signal);
      return range.end - range.start;
    } catch (failure) {
      const isLast = attempt >= context.retries || context.signal.aborted;
      if (isLast || !isRetryable(failure)) throw failure;
      const wait = delayBefore(failure, attempt, context.retryDelayMs);
      await sleep(wait, context.signal);
    }
  }
}
