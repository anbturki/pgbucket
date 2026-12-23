import { Readable } from "node:stream";
import { requireSizeBytes } from "./byte-store-arguments";
import { ByteSizeMismatchError } from "./byte-store-errors";
import { s3FailureOf } from "./s3-byte-store-failures";
import { sizedBody } from "./sized-body";

/**
 * The SDK's Node.js handler pipes only a Node.js `Readable`, and `pipe`
 * never listens for the source's `error` (`@smithy/node-http-handler`
 * `writeBody`): the abort signal ends the request instead, and this
 * listener keeps the error from being thrown as uncaught.
 */
function nodeBodyOf(body: ReadableStream<Uint8Array>): Readable {
  const readable = Readable.fromWeb(body);
  readable.on("error", () => {});
  return readable;
}

/**
 * Sends one upload whose body must hold `sizeBytes`. A body of another size
 * aborts the request mid-send: the store, told `Content-Length`, never
 * completes it, so nothing is kept.
 */
export async function sendSized<T>(
  body: ReadableStream<Uint8Array>,
  sizeBytes: number,
  send: (body: Readable, abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  requireSizeBytes(sizeBytes);
  const abort = new AbortController();
  let isMismatched = false;
  const sized = sizedBody(body, sizeBytes, () => {
    isMismatched = true;
    abort.abort();
  });
  try {
    return await send(nodeBodyOf(sized), abort.signal);
  } catch (error) {
    if (isMismatched) throw new ByteSizeMismatchError();
    throw error;
  }
}

export async function outagesOf<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw s3FailureOf(error);
  }
}
