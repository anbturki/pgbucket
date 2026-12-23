import type { ContentHashing } from "../application/content-hashing";

const ALGORITHM = "sha256";
const ENCODING = "hex";

/** `ContentHashing` on Bun's incremental hasher (https://bun.com/docs/runtime/hashing#bun-cryptohasher). */
export function createBunContentHashing(): ContentHashing {
  return {
    hashText: (text) =>
      new Bun.CryptoHasher(ALGORITHM).update(text).digest(ENCODING),
    digesting() {
      const hasher = new Bun.CryptoHasher(ALGORITHM);
      let digest: string | null = null;
      const stream = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          hasher.update(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          digest = hasher.digest(ENCODING);
        },
      });
      return {
        stream,
        digest() {
          if (digest === null) throw new Error("the body has not ended");
          return digest;
        },
      };
    },
  };
}
