import { sendChunk } from "./chunk-send";
import {
  STORAGE_UPLOAD_TASK_STATE,
  type StorageUploadTaskState,
} from "./protocol";
import type {
  ResumableSession,
  ResumableTarget,
  ResumableTransport,
} from "./resumable-transport";
import type { StorageObject } from "./storage-types";

/** Where the upload stands; `bytesTransferred` grows a whole chunk at a time, once the server holds it. */
export interface UploadSnapshot {
  readonly state: StorageUploadTaskState;
  readonly bytesTransferred: number;
  readonly totalBytes: number;
  /** Why the upload stopped, while `state` is `error`. */
  readonly error: unknown;
}

export type UploadListener = (snapshot: UploadSnapshot) => void;

/** A resumable upload: progress, pause, resume and cancel. */
export interface UploadTask {
  readonly snapshot: UploadSnapshot;
  /** Calls `listener` on every change; answers a function that stops it. */
  on(listener: UploadListener): () => void;
  /** Stops sending; the chunks the server holds stay. `false` unless running. */
  pause(): boolean;
  /** Sends what the server does not hold yet. `false` unless paused or stopped by an error. */
  resume(): boolean;
  /** Stops and drops the upload on the server. `false` once it ended. */
  cancel(): boolean;
  /** The file written. Rejects when the upload stops on an error or is canceled; after `resume()`, read it again. */
  readonly done: Promise<StorageObject>;
}

export interface UploadTaskOptions {
  /** Chunks sent at once. Default 4. */
  readonly concurrency?: number;
  /** Tries again per chunk after a send lost to the network, a 5xx or a 429; never after another refusal. Default 2. */
  readonly retries?: number;
  /** The wait before the first try again, doubled before each next one; a 429's `Retry-After` wins. Default 500. */
  readonly retryDelayMs?: number;
}

export const DEFAULT_UPLOAD_TASK = {
  concurrency: 4,
  retries: 2,
  retryDelayMs: 500,
} as const;

const { running, paused, success, canceled, error } = STORAGE_UPLOAD_TASK_STATE;
const STOPPABLE: readonly StorageUploadTaskState[] = [running, paused, error];

/** Why a canceled upload's `done` rejects. */
export class UploadCanceledError extends Error {
  constructor() {
    super("the upload was canceled");
    this.name = "UploadCanceledError";
  }
}

interface Deferred {
  readonly promise: Promise<StorageObject>;
  resolve(object: StorageObject): void;
  reject(reason: unknown): void;
}

function deferred(): Deferred {
  const { promise, resolve, reject } = Promise.withResolvers<StorageObject>();
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function windowsOf(indexes: readonly number[], size: number): number[][] {
  const windows: number[][] = [];
  for (let at = 0; at < indexes.length; at += size) {
    windows.push(indexes.slice(at, at + size));
  }
  return windows;
}

interface Settings {
  readonly concurrency: number;
  readonly retries: number;
  readonly retryDelayMs: number;
}

function sizeOf(session: ResumableSession, indexes: Iterable<number>): number {
  let bytes = 0;
  for (const index of indexes) {
    const range = session.chunks[index];
    if (range !== undefined) bytes += range.end - range.start;
  }
  return bytes;
}

/** One upload's run: each `start()` is a new attempt, and an attempt a later one replaced changes nothing. */
class ResumableUpload implements UploadTask {
  #snapshot: UploadSnapshot;
  #result = deferred();
  #session: ResumableSession | null = null;
  #controller = new AbortController();
  #attempt = 0;
  readonly #listeners = new Set<UploadListener>();
  readonly #transport: ResumableTransport;
  readonly #target: ResumableTarget;
  readonly #settings: Settings;

  constructor(
    transport: ResumableTransport,
    target: ResumableTarget,
    settings: Settings,
  ) {
    this.#transport = transport;
    this.#target = target;
    this.#settings = settings;
    this.#snapshot = {
      state: running,
      bytesTransferred: 0,
      totalBytes: target.file.size,
      error: null,
    };
  }

  get snapshot(): UploadSnapshot {
    return this.#snapshot;
  }

  get done(): Promise<StorageObject> {
    return this.#result.promise;
  }

  on(listener: UploadListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  pause(): boolean {
    if (this.#snapshot.state !== running) return false;
    this.#update({ state: paused });
    this.#controller.abort();
    return true;
  }

  resume(): boolean {
    const { state } = this.#snapshot;
    if (state !== paused && state !== error) return false;
    if (state === error) this.#result = deferred();
    this.#update({ state: running, error: null });
    this.start();
    return true;
  }

  cancel(): boolean {
    if (!STOPPABLE.includes(this.#snapshot.state)) return false;
    this.#update({ state: canceled });
    this.#controller.abort();
    this.#dropSession();
    this.#result.reject(new UploadCanceledError());
    return true;
  }

  start(): void {
    this.#attempt += 1;
    const own = this.#attempt;
    this.#controller = new AbortController();
    this.#run(own, this.#controller.signal).catch((failure: unknown) =>
      this.#stopped(own, failure),
    );
  }

  #update(change: Partial<UploadSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) listener(this.#snapshot);
  }

  /** Best effort: a session left behind expires on the server by itself. */
  #dropSession(): void {
    this.#session?.abort().catch(() => undefined);
  }

  #stopped(own: number, failure: unknown): void {
    if (this.#snapshot.state === canceled) this.#dropSession();
    const isCurrent = own === this.#attempt;
    if (!isCurrent || this.#snapshot.state !== running) return;
    this.#update({ state: error, error: failure });
    this.#result.reject(failure);
  }

  async #run(own: number, signal: AbortSignal): Promise<void> {
    this.#session ??= await this.#transport.open(this.#target, signal);
    await this.#sendMissing(this.#session, signal);
    const written = await this.#session.finish(signal);
    const isStillRunning = this.#snapshot.state === running;
    if (own !== this.#attempt || !isStillRunning) return;
    this.#update({ state: success });
    this.#result.resolve(written);
  }

  async #sendMissing(session: ResumableSession, signal: AbortSignal) {
    const held = await session.landed(signal);
    let sent = sizeOf(session, held);
    this.#update({ bytesTransferred: sent });
    const all = session.chunks.map((_, index) => index);
    const missing = all.filter((index) => !held.has(index));
    const width = Math.min(this.#settings.concurrency, session.maxConcurrency);
    const { retries, retryDelayMs } = this.#settings;
    const context = { signal, retries, retryDelayMs };
    for (const window of windowsOf(missing, width)) {
      await session.prepare(window, signal);
      const sends = window.map(async (index) => {
        const bytes = await sendChunk(
          session,
          index,
          this.#target.file,
          context,
        );
        sent += bytes;
        this.#update({ bytesTransferred: sent });
      });
      await Promise.all(sends);
    }
  }
}

/** Runs `target`'s upload over `transport` and answers the task that controls it. */
export function startUploadTask(
  transport: ResumableTransport,
  target: ResumableTarget,
  options: UploadTaskOptions = {},
): UploadTask {
  const upload = new ResumableUpload(transport, target, {
    concurrency: options.concurrency ?? DEFAULT_UPLOAD_TASK.concurrency,
    retries: options.retries ?? DEFAULT_UPLOAD_TASK.retries,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_UPLOAD_TASK.retryDelayMs,
  });
  upload.start();
  return upload;
}
