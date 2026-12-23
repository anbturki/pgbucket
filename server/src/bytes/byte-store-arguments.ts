import {
  type ByteRange,
  MAX_BYTE_LIST_LIMIT,
  MAX_MULTIPART_PART_NUMBER,
  MAX_PRESIGN_EXPIRY_SECONDS,
} from "./byte-store";

/**
 * Argument bounds every adapter checks alike. A value outside them is a
 * caller's bug (the server bounds its settings first), so it is a
 * `RangeError`, never a refusal the client sees.
 */
function requireWholeNumber(value: number, name: string, min: number): void {
  const isWhole = Number.isSafeInteger(value) && value >= min;
  if (!isWhole) {
    throw new RangeError(`${name} must be a whole number of at least ${min}`);
  }
}

export function requireSizeBytes(sizeBytes: number): void {
  requireWholeNumber(sizeBytes, "sizeBytes", 0);
}

export function requireRange(range: ByteRange): void {
  requireWholeNumber(range.offset, "range.offset", 0);
  requireWholeNumber(range.length, "range.length", 1);
}

export function requirePresignExpiry(expiresInSeconds: number): void {
  requireWholeNumber(expiresInSeconds, "expiresInSeconds", 1);
  if (expiresInSeconds > MAX_PRESIGN_EXPIRY_SECONDS) {
    throw new RangeError(
      `expiresInSeconds must be at most ${MAX_PRESIGN_EXPIRY_SECONDS}`,
    );
  }
}

export function requireListLimit(limit: number): void {
  requireWholeNumber(limit, "limit", 1);
  if (limit > MAX_BYTE_LIST_LIMIT) {
    throw new RangeError(`limit must be at most ${MAX_BYTE_LIST_LIMIT}`);
  }
}

export function requirePartNumber(partNumber: number): void {
  requireWholeNumber(partNumber, "partNumber", 1);
  if (partNumber > MAX_MULTIPART_PART_NUMBER) {
    throw new RangeError(
      `partNumber must be at most ${MAX_MULTIPART_PART_NUMBER}`,
    );
  }
}
