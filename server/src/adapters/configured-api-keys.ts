import { createHash, timingSafeEqual } from "node:crypto";
import type { ApiKey, ApiKeys } from "../application/api-keys";
import type { KeyKind } from "../constants";

export interface ConfiguredKey {
  readonly name: string;
  readonly kind: KeyKind;
  readonly text: string;
}

function digestOf(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/** Keeps digests alone, and compares every one in constant time, so neither memory nor timing gives a key away. */
export function createConfiguredApiKeys(
  configured: readonly ConfiguredKey[],
): ApiKeys {
  const keys = configured.map(({ name, kind, text }) => ({
    key: { name, kind },
    digest: digestOf(text),
  }));
  return {
    find(text) {
      const digest = digestOf(text);
      let found: ApiKey | null = null;
      for (const each of keys) {
        if (timingSafeEqual(each.digest, digest)) found = each.key;
      }
      return found;
    },
  };
}
