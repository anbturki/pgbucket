import { AppError } from "../errors";

/** Work done before a keyed transaction: its value, or the refusal it met, which the transaction answers once it has looked for a replay. */
export type Deferred<T> =
  | { readonly done: true; readonly value: T }
  | { readonly done: false; readonly refusal: AppError };

/** A refusal is kept for the keyed transaction to answer (or replay the first answer in its place); anything else throws now. */
export async function deferRefusal<T>(
  work: () => Promise<T>,
): Promise<Deferred<T>> {
  try {
    return { done: true, value: await work() };
  } catch (error) {
    if (error instanceof AppError) return { done: false, refusal: error };
    throw error;
  }
}

export function deferredValue<T>(deferred: Deferred<T>): T {
  if (!deferred.done) throw deferred.refusal;
  return deferred.value;
}
