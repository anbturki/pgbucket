import { MS_PER_SECOND } from "../application/time";
import { RESUMABLE_BODY_IDLE_SECONDS } from "../constants";

type Body = NonNullable<Request["body"]>;
type Read = Awaited<ReturnType<ReturnType<Body["getReader"]>["read"]>>;

/** `null` once the connection broke or sent nothing for the whole idle time. */
async function nextOf(read: Promise<Read>): Promise<Read | null> {
  const idle = Promise.withResolvers<null>();
  const timer = setTimeout(
    () => idle.resolve(null),
    RESUMABLE_BODY_IDLE_SECONDS * MS_PER_SECOND,
  );
  try {
    return await Promise.race([read.catch(() => null), idle.promise]);
  } finally {
    clearTimeout(timer);
  }
}

function endingAtBreak(body: Body): Body {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      const next = await nextOf(reader.read());
      if (next === null || next.done) {
        controller.close();
        return;
      }
      controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/**
 * The request with a body that ends, not fails, where its connection broke.
 * `@tus/server` keeps the bytes of a broken request only on Node, where it
 * sees the socket; given a failed web stream it holds the upload's lock and
 * an open file instead, which Bun later ends the process for.
 */
export function endingAtDisconnect(request: Request): Request {
  if (request.body === null) return request;
  return new Request(request, { body: endingAtBreak(request.body) });
}
