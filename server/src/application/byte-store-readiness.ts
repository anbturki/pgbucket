import type { ByteStore } from "../bytes/byte-store";
import { ADAPTER_HEALTH_STATUS } from "../constants";

export type ByteStoreHealth = Awaited<ReturnType<ByteStore["health"]>>;

export interface ByteStoreReadinessDeps {
  readonly byteStore: Pick<ByteStore, "health">;
  /** How long an answer is reused, so a burst of probes asks the store once. */
  readonly lifeMs: number;
  readonly now: () => Date;
  /** A check that did not pass: its detail is for the log alone, never for `/readyz`. */
  readonly onNotPassing: (health: ByteStoreHealth) => void;
}

interface Answer {
  readonly ready: boolean;
  readonly expiresAt: number;
}

/** Whether the byte store answers its own check (`warn` still serves); every answer kept for its life. */
export function createByteStoreReadiness(
  deps: ByteStoreReadinessDeps,
): () => Promise<boolean> {
  let last: Answer | null = null;
  return async () => {
    const at = deps.now().getTime();
    if (last !== null && last.expiresAt > at) return last.ready;
    const health = await deps.byteStore.health();
    if (health.status !== ADAPTER_HEALTH_STATUS.pass) deps.onNotPassing(health);
    const ready = health.status !== ADAPTER_HEALTH_STATUS.fail;
    last = { ready, expiresAt: at + deps.lifeMs };
    return ready;
  };
}
