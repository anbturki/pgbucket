import type { KeyKind } from "../constants";

export interface ApiKey {
  readonly name: string;
  readonly kind: KeyKind;
}

/** The keys the server was configured with. */
export interface ApiKeys {
  /** The key `text` is; `null` when it is none of them. */
  find(text: string): ApiKey | null;
}
