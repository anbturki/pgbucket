import {
  type ContentHashing,
  canonicalJson,
} from "../application/content-hashing";
import type { Answer, KeyedAnswers } from "../application/keyed-answers";
import type { ScopedTransaction } from "../application/request-scope";
import type { StorageCall } from "../application/storage-call";
import type { RoutedCall } from "../application/storage-routes";
import type { StorageOperation } from "../constants";
import { answerResponse, storageCallOf } from "./storage-request";

export interface KeyedMutationDeps {
  readonly keyed: KeyedAnswers;
  readonly hashing: ContentHashing;
}

export interface MutationSpec {
  readonly operation: StorageOperation;
  /** What the fingerprint covers beside the method and path: the body, or an empty's page; `null` for none. */
  readonly body: unknown;
  run(tx: ScopedTransaction, call: StorageCall): Promise<Answer>;
}

/** One mutation in the call's scoped transaction, keyed by its `Idempotency-Key`. */
export async function keyedMutation(
  deps: KeyedMutationDeps,
  routed: RoutedCall,
  pattern: string,
  spec: MutationSpec,
): Promise<Response> {
  const call = storageCallOf(routed, pattern);
  const fingerprint = deps.hashing.hashText(
    [call.method, call.path, canonicalJson(spec.body)].join("\n"),
  );
  const answer = await deps.keyed.answer(
    call,
    spec.operation,
    fingerprint,
    (tx) => spec.run(tx, call),
  );
  return answerResponse(answer);
}
