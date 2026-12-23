import { ByteKeyRefusedError } from "./byte-store-errors";

const UUID_TEXT =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BYTE_KEY = new RegExp(`^${UUID_TEXT}/${UUID_TEXT}$`);
const FOLDER = new RegExp(`^${UUID_TEXT}$`);
const SEPARATOR = "/";

/**
 * Where one file's bytes are kept: `<installation id>/<uuid>`. The first part
 * comes from the server's own database, so the byte sweep of one database
 * never lists, and never deletes, what another keeps in the same bucket. No
 * bucket or file name is in it, so a rename moves no bytes.
 */
export function byteKeyOf(installationId: string, uuid: string): string {
  return `${installationId}${SEPARATOR}${uuid}`;
}

/** The part of a key that tells it from its installation's others. */
export function uuidOfByteKey(key: string): string {
  return key.slice(key.indexOf(SEPARATOR) + 1);
}

export function isByteKey(key: string): boolean {
  return BYTE_KEY.test(key);
}

/** Every adapter calls this before anything is read or written. */
export function requireByteKey(key: string): void {
  if (!isByteKey(key)) throw new ByteKeyRefusedError();
}

/** What every key of an installation starts with; refused unless it names one, so a listing never covers a whole bucket. */
export function byteFolderOf(installationId: string): string {
  if (!FOLDER.test(installationId)) throw new ByteKeyRefusedError();
  return `${installationId}${SEPARATOR}`;
}
