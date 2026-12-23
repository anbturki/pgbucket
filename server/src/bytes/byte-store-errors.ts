import type { StorageByteStoreCapability } from "../constants";

/**
 * The refusals every byte store reports alike, so the server maps them to
 * its own error codes without knowing the store. An outage of the whole
 * store is `AppError("unavailable")` instead. None names a key: a key may
 * come from a row an attacker shaped.
 */
export class ByteKeyRefusedError extends Error {
  constructor() {
    super("refusing a byte key outside the key grammar");
    this.name = "ByteKeyRefusedError";
  }
}

/** The body held more or fewer bytes than the caller declared; nothing was kept. */
export class ByteSizeMismatchError extends Error {
  constructor() {
    super("the body does not match its declared size");
    this.name = "ByteSizeMismatchError";
  }
}

/** The range starts at or past the object's end. */
export class ByteRangeRefusedError extends Error {
  constructor() {
    super("the range is outside the object");
    this.name = "ByteRangeRefusedError";
  }
}

/** A put that may only create found the key already holding bytes. */
export class ByteKeyTakenError extends Error {
  constructor() {
    super("the key already holds bytes");
    this.name = "ByteKeyTakenError";
  }
}

/** No open multipart upload with this id for this key: never begun, completed, aborted or another key's. */
export class MultipartUploadMissingError extends Error {
  constructor() {
    super("no open multipart upload for this key");
    this.name = "MultipartUploadMissingError";
  }
}

/** A completion named a part that never landed, or a part's etag that does not match. */
export class MultipartPartsRefusedError extends Error {
  constructor() {
    super("the parts do not match the uploaded parts");
    this.name = "MultipartPartsRefusedError";
  }
}

/** The call needs a capability this store did not declare. */
export class ByteStoreCapabilityMissingError extends Error {
  constructor(capability: StorageByteStoreCapability) {
    super(`this byte store lacks the ${capability} capability`);
    this.name = "ByteStoreCapabilityMissingError";
  }
}
