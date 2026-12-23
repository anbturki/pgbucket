import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  type Stats,
  statSync,
} from "node:fs";

/** Any secret read here is a few hundred bytes. */
export const MAX_SECRET_FILE_BYTES = 16 * 1024;

/** Every permission bit outside the owner's: a secret file is refused unless `mode & 0o077 == 0` (600 or 400). */
const GROUP_OR_OTHERS = 0o077;

export const SECRET_FILE_REFUSAL = {
  unreadable: "unreadable",
  notRegular: "not_regular",
  notPrivate: "not_private",
  tooLarge: "too_large",
  replaced: "replaced",
} as const;

export type SecretFileRefusal =
  (typeof SECRET_FILE_REFUSAL)[keyof typeof SECRET_FILE_REFUSAL];

const MESSAGE_OF: Readonly<Record<SecretFileRefusal, string>> = {
  [SECRET_FILE_REFUSAL.unreadable]: "the file cannot be read",
  [SECRET_FILE_REFUSAL.notRegular]: "not a regular file",
  [SECRET_FILE_REFUSAL.notPrivate]:
    "its group or others have access to the file; want mode 600 or 400 (chmod 600)",
  [SECRET_FILE_REFUSAL.tooLarge]: `the file is over ${MAX_SECRET_FILE_BYTES} bytes`,
  [SECRET_FILE_REFUSAL.replaced]: "the file changed while it was read",
};

/** Names the variable or flag that named the file and why it was refused; never the path's content. */
export class SecretFileError extends Error {
  readonly variable: string;
  readonly reason: SecretFileRefusal;

  constructor(variable: string, reason: SecretFileRefusal) {
    super(`${variable}: ${MESSAGE_OF[reason]}`);
    this.name = "SecretFileError";
    this.variable = variable;
    this.reason = reason;
  }
}

function judge(info: Stats, variable: string): void {
  if (!info.isFile()) {
    throw new SecretFileError(variable, SECRET_FILE_REFUSAL.notRegular);
  }
  if ((info.mode & GROUP_OR_OTHERS) !== 0) {
    throw new SecretFileError(variable, SECRET_FILE_REFUSAL.notPrivate);
  }
}

function isSameFile(named: Stats, opened: Stats): boolean {
  return named.dev === opened.dev && named.ino === opened.ino;
}

function attempt<T>(variable: string, work: () => T): T {
  try {
    return work();
  } catch {
    throw new SecretFileError(variable, SECRET_FILE_REFUSAL.unreadable);
  }
}

/** At most one byte past the bound, so a larger file is told apart without reading it all. */
function readBounded(fd: number, variable: string): Buffer {
  const buffer = Buffer.alloc(MAX_SECRET_FILE_BYTES + 1);
  let filled = 0;
  while (filled < buffer.length) {
    const read = attempt(variable, () =>
      readSync(fd, buffer, filled, buffer.length - filled, null),
    );
    if (read === 0) break;
    filled += read;
  }
  if (filled > MAX_SECRET_FILE_BYTES) {
    throw new SecretFileError(variable, SECRET_FILE_REFUSAL.tooLarge);
  }
  return buffer.subarray(0, filled);
}

/** The text of the secret file at `path`, which `variable` named. Stat, open without blocking (a file swapped for a FIFO after the stat must not hang the open), stat the open file, refuse unless both are the same regular file, then read at most `MAX_SECRET_FILE_BYTES`. Every refusal is a `SecretFileError` naming `variable`, never the content. */
export function readSecretFile(path: string, variable: string): string {
  const named = attempt(variable, () => statSync(path));
  judge(named, variable);
  const fd = attempt(variable, () =>
    openSync(path, constants.O_RDONLY | constants.O_NONBLOCK),
  );
  try {
    const opened = attempt(variable, () => fstatSync(fd));
    if (!isSameFile(named, opened)) {
      throw new SecretFileError(variable, SECRET_FILE_REFUSAL.replaced);
    }
    judge(opened, variable);
    return readBounded(fd, variable).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Every line break at the end: what `$(cat file)` drops, and the `\r\n` a file saved on Windows ends with. */
const TRAILING_LINE_BREAKS = /[\r\n]+$/;

/** `readSecretFile` with the line breaks at its end dropped: the one rule for a secret kept in a file. */
export function readSecretText(path: string, variable: string): string {
  return readSecretFile(path, variable).replace(TRAILING_LINE_BREAKS, "");
}

export const SECRET_FILE_SUFFIX = "_FILE";

export type SecretSource = Readonly<Record<string, string | undefined>>;

/** `variable` from `source`, or read from the file its `<variable>_FILE` names; both set throws, naming both and never a value. */
export function secretOf(
  source: SecretSource,
  variable: string,
): string | undefined {
  const fileVariable = `${variable}${SECRET_FILE_SUFFIX}`;
  const path = source[fileVariable];
  if (path === undefined || path === "") return source[variable];
  if (source[variable] !== undefined) {
    throw new Error(`set one of ${variable} and ${fileVariable}, not both`);
  }
  return readSecretText(path, fileVariable);
}
