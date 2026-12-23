import type {
  SessionDetails,
  SignedPart,
} from "../application/multipart-sessions";
import {
  partCountOf,
  type UploadSession,
} from "../application/upload-sessions";
import type { UploadedPart } from "../bytes/byte-store";
import type { JsonObject } from "./storage-views";

/** A session as its creator needs it to send parts: never its byte key or the byte store's upload id. */
export function sessionView(session: UploadSession): JsonObject {
  return {
    id: session.id,
    bucket: session.bucketName,
    name: session.name,
    size_bytes: session.sizeBytes,
    part_size_bytes: session.partSizeBytes,
    part_count: partCountOf(session),
    expires_at: session.expiresAt.toISOString(),
  };
}

/** A session as a client resumes it: its answer at creation and how many parts have landed. */
export function sessionDetailsView(details: SessionDetails): JsonObject {
  return { ...sessionView(details.session), parts_landed: details.partsLanded };
}

/** Where to send one part, how, which headers to send, and until when. */
export function signedPartView(part: SignedPart): JsonObject {
  return {
    part_number: part.partNumber,
    url: part.request.url,
    method: part.request.method,
    headers: { ...part.request.headers },
    expires_at: part.expiresAt.toISOString(),
  };
}

/** A part the byte store holds: which one and its size; its tag stays inside. */
export function landedPartView(part: UploadedPart): JsonObject {
  return { part_number: part.partNumber, size_bytes: part.sizeBytes };
}
