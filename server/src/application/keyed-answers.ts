import type { StorageOperation } from "../constants";
import { AppError, type JsonValue, toProblemDetails } from "../errors";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type { IdempotencyRecordId, StorageTablesOf } from "./storage-tables";
import { MS_PER_SECOND } from "./time";

/** What a mutation answers, as kept for a replay. */
export interface Answer {
  readonly status: number;
  readonly body: JsonValue;
}

export interface KeyedAnswerDeps {
  readonly tables: StorageTablesOf;
  readonly now: () => Date;
  /** How long a record replays. */
  readonly ttlSeconds: number;
}

const FIRST_CLIENT_ERROR = 400;
const FIRST_SERVER_ERROR = 500;
const TOO_MANY_REQUESTS = 429;
/** Refusals about the key itself are never recorded under it. */
const UNRECORDED_CODES = new Set<string>([
  "idempotency_request_in_progress",
  "idempotency_key_reused",
]);

/** An idempotency key belongs to the API key, and with a user token that user too; through a signed URL, to that URL's file as well. */
function recordIdOf(call: StorageCall): IdempotencyRecordId | null {
  const key = call.idempotencyKey;
  if (key === null) return null;
  const { principal } = call;
  const parts = [principal.caller.keyId];
  const user = principal.user?.subject;
  if (user !== undefined) parts.push("user", user);
  if (call.signedPath !== null) parts.push("url", call.signedPath);
  return {
    caller: parts.join(" "),
    method: call.method,
    route: call.route,
    key,
  };
}

/** A 4xx a retry would only meet again; never a 429, which asks to come back later. */
function isRecordedRefusal(error: unknown): error is AppError {
  if (!(error instanceof AppError)) return false;
  const isClientError =
    error.status >= FIRST_CLIENT_ERROR && error.status < FIRST_SERVER_ERROR;
  const isRetryable = error.status === TOO_MANY_REQUESTS;
  return isClientError && !isRetryable && !UNRECORDED_CODES.has(error.code);
}

/** One keyed request: its record's id and the fingerprint of what it asked. */
interface KeyedRequest {
  readonly id: IdempotencyRecordId;
  readonly fingerprint: string;
}

/** Takes the key without waiting, then answers the live record's replay, refuses another fingerprint, or `null` for a first request. */
function claim(
  deps: KeyedAnswerDeps,
  tx: ScopedTransaction,
  keyed: KeyedRequest,
) {
  return tx.asService(async (raw): Promise<Answer | null> => {
    const rows = deps.tables(raw).idempotency;
    if (!(await rows.lock(keyed.id))) {
      throw new AppError("idempotency_request_in_progress");
    }
    const record = await rows.find(keyed.id, deps.now());
    if (record === null) return null;
    if (record.fingerprint !== keyed.fingerprint) {
      throw new AppError("idempotency_key_reused");
    }
    return { status: record.status, body: record.body };
  });
}

function save(
  deps: KeyedAnswerDeps,
  tx: ScopedTransaction,
  keyed: KeyedRequest,
  answer: Answer,
) {
  const expiresAt = new Date(
    deps.now().getTime() + deps.ttlSeconds * MS_PER_SECOND,
  );
  const record = { fingerprint: keyed.fingerprint, ...answer };
  return tx.asService((raw) =>
    deps.tables(raw).idempotency.save(keyed.id, record, expiresAt),
  );
}

/** Claims, runs and records inside a transaction the caller already holds: an upload's last one. */
async function withinTransaction(
  deps: KeyedAnswerDeps,
  tx: ScopedTransaction,
  request: { readonly call: StorageCall; readonly fingerprint: string },
  work: () => Promise<Answer>,
): Promise<Answer> {
  const id = recordIdOf(request.call);
  if (id === null) return work();
  const keyed = { id, fingerprint: request.fingerprint };
  const replay = await claim(deps, tx, keyed);
  if (replay !== null) return replay;
  const answer = await work();
  await save(deps, tx, keyed, answer);
  return answer;
}

interface AnsweredRequest {
  readonly call: StorageCall;
  readonly operation: StorageOperation;
  readonly fingerprint: string;
}

/** A refusal recorded by a short transaction of its own, the write's having rolled back. */
async function recordRefusal(
  deps: KeyedAnswerDeps,
  request: AnsweredRequest,
  error: unknown,
) {
  if (!isRecordedRefusal(error)) return;
  const { call } = request;
  const body = toProblemDetails(error, call.path);
  const refusal = async () => ({ status: error.status, body });
  await scoped(call, request.operation, (tx) =>
    withinTransaction(deps, tx, request, refusal),
  );
}

/** Idempotent writes: the key is claimed first in the write's own transaction (an advisory lock taken without waiting), the same key and fingerprint replay the recorded answer, another fingerprint is refused, and the answer is recorded before the transaction ends, so a crash leaves neither. */
export function createKeyedAnswers(deps: KeyedAnswerDeps) {
  return {
    within: (
      tx: ScopedTransaction,
      call: StorageCall,
      fingerprint: string,
      work: () => Promise<Answer>,
    ) => withinTransaction(deps, tx, { call, fingerprint }, work),

    /** `work` in the call's scoped transaction, keyed when the call carries an `Idempotency-Key`. */
    async answer(
      call: StorageCall,
      operation: StorageOperation,
      fingerprint: string,
      work: (tx: ScopedTransaction) => Promise<Answer>,
    ): Promise<Answer> {
      const request = { call, operation, fingerprint };
      try {
        return await scoped(call, operation, (tx) =>
          withinTransaction(deps, tx, request, () => work(tx)),
        );
      } catch (error) {
        // Best effort: a refusal left unrecorded is met again by the retry, never lost.
        await recordRefusal(deps, request, error).catch(() => undefined);
        throw error;
      }
    },
  };
}

export type KeyedAnswers = ReturnType<typeof createKeyedAnswers>;
