import type { KeyKind } from "../constants";

/** Who sent a request, as its API key says. */
export interface Caller {
  /** The key's configured name; whose idempotency keys a call's are. */
  readonly keyId: string;
  readonly keyKind: KeyKind;
  readonly requestId: string;
  readonly clientAddress: string;
}
