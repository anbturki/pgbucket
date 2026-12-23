import { ByteSizeMismatchError } from "./byte-store-errors";

/** The body passed through unchanged, erroring with `ByteSizeMismatchError` the moment it holds more than `sizeBytes`, or ends holding fewer, so a store never keeps a body of another size than the one checked against the limits. `onMismatch` runs first, to abort a request already sending. */
export function sizedBody(
  body: ReadableStream<Uint8Array>,
  sizeBytes: number,
  onMismatch: () => void = () => {},
): ReadableStream<Uint8Array> {
  let seen = 0;
  const refuse = (controller: TransformStreamDefaultController<Uint8Array>) => {
    onMismatch();
    controller.error(new ByteSizeMismatchError());
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > sizeBytes) {
          refuse(controller);
          return;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (seen < sizeBytes) refuse(controller);
      },
    }),
  );
}
