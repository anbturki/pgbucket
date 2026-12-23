import { refusalOf } from "./api-error";
import {
  hasNumbers,
  hasStrings,
  isFields,
  isListOf,
  isTextOrNull,
} from "./guards";
import { STORAGE_API_LIMITS, STORAGE_UPSERT_HEADER } from "./protocol";
import type {
  ByteRange,
  ResumableSession,
  ResumableTarget,
  ResumableTransport,
} from "./resumable-transport";
import { cacheControlOf } from "./storage-file-fields";
import { jsonBody, type StorageTransport } from "./storage-transport";
import {
  answerOf,
  objectOf,
  type SignedUrl,
  signedUrlOf,
} from "./storage-types";

interface SessionAnswer {
  readonly id: string;
  readonly part_size_bytes: number;
  readonly part_count: number;
}

interface LandedPart {
  readonly part_number: number;
  readonly size_bytes: number;
}

interface PartsPage {
  readonly data: readonly LandedPart[];
  readonly nextCursor: string | null;
}

const TRUE = "true";
const NOT_PARTS = "the answer is not a page of parts";
const NOT_SESSION = "the answer is not an upload session";
/** The browser sets it from the body; a part's URL is signed for that same size. */
const CONTENT_LENGTH = "content-length";

function isSessionAnswer(value: unknown): value is SessionAnswer {
  return (
    isFields(value) &&
    hasStrings(value, ["id"]) &&
    hasNumbers(value, ["part_size_bytes", "part_count"])
  );
}

function isLandedPart(value: unknown): value is LandedPart {
  return isFields(value) && hasNumbers(value, ["part_number", "size_bytes"]);
}

function isPartsPage(value: unknown): value is PartsPage {
  return (
    isFields(value) &&
    isListOf(value.data, isLandedPart) &&
    isTextOrNull(value.nextCursor)
  );
}

interface SignedPart {
  readonly partNumber: number;
  readonly signed: SignedUrl;
}

function signedPartOf(value: unknown): SignedPart | null {
  const signed = signedUrlOf(value);
  if (signed === null || !isFields(value)) return null;
  const partNumber = value.part_number;
  if (typeof partNumber !== "number") return null;
  return { partNumber, signed };
}

function signedPartsOf(value: unknown): readonly SignedPart[] | null {
  if (!isFields(value) || !Array.isArray(value.data)) return null;
  const parts = value.data.map(signedPartOf);
  return parts.every((part) => part !== null) ? parts : null;
}

function chunksOf(sizeBytes: number, answer: SessionAnswer): ByteRange[] {
  const chunks: ByteRange[] = [];
  for (let index = 0; index < answer.part_count; index += 1) {
    const start = index * answer.part_size_bytes;
    const end = Math.min(start + answer.part_size_bytes, sizeBytes);
    chunks.push({ start, end });
  }
  return chunks;
}

function headersToSend(signed: SignedUrl): Headers {
  const headers = new Headers(signed.headers);
  headers.delete(CONTENT_LENGTH);
  return headers;
}

/** One open session, with the part URLs signed and not yet used. */
interface OpenSession {
  readonly transport: StorageTransport;
  readonly id: string;
  readonly chunks: readonly ByteRange[];
  readonly urls: Map<number, SignedUrl>;
}

/** Part numbers are 1-based; chunk indexes 0-based. */
const partNumberOf = (index: number) => index + 1;
const indexOf = (partNumber: number) => partNumber - 1;

async function signParts(
  open: OpenSession,
  indexes: readonly number[],
  signal: AbortSignal,
) {
  const perCall = STORAGE_API_LIMITS.partNumbersPerSign;
  for (let at = 0; at < indexes.length; at += perCall) {
    const batch = indexes.slice(at, at + perCall);
    const answer = await open.transport.json({
      route: "signUploadParts",
      params: { id: open.id },
      ...jsonBody({ part_numbers: batch.map(partNumberOf) }),
      signal,
    });
    const parts = answerOf(answer, signedPartsOf, "signed part URLs");
    for (const part of parts)
      open.urls.set(indexOf(part.partNumber), part.signed);
  }
}

async function landedPage(
  open: OpenSession,
  cursor: string | null,
  signal: AbortSignal,
): Promise<PartsPage> {
  const answer = await open.transport.json({
    route: "listUploadParts",
    params: { id: open.id },
    query: { limit: STORAGE_API_LIMITS.listMaxLimit, cursor },
    signal,
  });
  if (!isPartsPage(answer)) throw new TypeError(NOT_PARTS);
  return answer;
}

/** The chunks held whole: a part cut short by a lost connection is sent again. */
async function landedChunks(open: OpenSession, signal: AbortSignal) {
  const held = new Set<number>();
  let cursor: string | null = null;
  do {
    const page = await landedPage(open, cursor, signal);
    for (const part of page.data) {
      const index = indexOf(part.part_number);
      const chunk = open.chunks[index];
      const isWhole =
        chunk !== undefined && chunk.end - chunk.start === part.size_bytes;
      if (isWhole) held.add(index);
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return held;
}

/** A part's URL is used once: a retry signs a fresh one, so an expired URL never fails twice. */
async function sendPart(
  open: OpenSession,
  part: { readonly index: number; readonly bytes: Blob },
  signal: AbortSignal,
) {
  if (!open.urls.has(part.index)) await signParts(open, [part.index], signal);
  const signed = open.urls.get(part.index);
  if (signed === undefined) {
    throw new TypeError(`part ${partNumberOf(part.index)} has no URL`);
  }
  open.urls.delete(part.index);
  const request = new Request(signed.url, {
    method: signed.method,
    headers: headersToSend(signed),
    body: part.bytes,
    signal,
  });
  const response = await open.transport.sendSigned(request);
  if (!response.ok) throw await refusalOf(response, new URL(signed.url));
  await response.body?.cancel();
}

function sessionOf(
  open: OpenSession,
  maxConcurrency: number,
): ResumableSession {
  const { transport, id } = open;
  return {
    chunks: open.chunks,
    maxConcurrency,
    landed: (signal) => landedChunks(open, signal),
    prepare: (indexes, signal) =>
      signParts(
        open,
        indexes.filter((index) => !open.urls.has(index)),
        signal,
      ),
    send: (index, bytes, signal) => sendPart(open, { index, bytes }, signal),
    async finish(signal) {
      const answer = await transport.json({
        route: "completeUploadSession",
        params: { id },
        signal,
      });
      return answerOf(answer, objectOf, "a file's details");
    },
    abort: () =>
      transport.empty({ route: "abortUploadSession", params: { id } }),
  };
}

async function openSession(
  transport: StorageTransport,
  target: ResumableTarget,
  signal: AbortSignal,
): Promise<SessionAnswer> {
  const headers: Record<string, string> = {};
  if (target.upsert) headers[STORAGE_UPSERT_HEADER] = TRUE;
  const body = {
    bucket_name: target.bucket,
    object_name: target.path,
    size_bytes: target.file.size,
    content_type: target.contentType,
    cache_control: cacheControlOf(target.cacheControl),
    metadata: target.metadata,
  };
  const answer = await transport.json({
    route: "createUploadSession",
    ...jsonBody(body, headers),
    signal,
  });
  if (!isSessionAnswer(answer)) throw new TypeError(NOT_SESSION);
  return answer;
}

/** A resumable upload over the server's multipart sessions: parts sent straight to signed URLs, any order, resumed by listing the parts held. */
export function createMultipartTransport(
  transport: StorageTransport,
  maxConcurrency: number,
): ResumableTransport {
  return {
    async open(target, signal) {
      const session = await openSession(transport, target, signal);
      const open = {
        transport,
        id: session.id,
        chunks: chunksOf(target.file.size, session),
        urls: new Map<number, SignedUrl>(),
      };
      return sessionOf(open, maxConcurrency);
    },
  };
}
