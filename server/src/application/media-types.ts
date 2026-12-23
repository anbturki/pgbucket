// parseMediaType and the wildcard match are ported from supabase/storage
// (src/storage/validators/mime-type.ts, commit be3cecb4), Apache License 2.0; changed: see NOTICE.

/** RFC 9110 sections 5.6.2, 5.6.4 and 5.6.6: a token, a quoted string, and the parameters after a media type. */
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const QUOTED_STRING = String.raw`"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"`;
const MEDIA_TYPE = new RegExp(String.raw`^[\t ]*(${TOKEN})/(${TOKEN})[\t ]*`);
const PARAMETER = new RegExp(
  String.raw`;[\t ]*(?:${TOKEN}=(?:${TOKEN}|${QUOTED_STRING})[\t ]*)?`,
  "y",
);

const WILDCARD = "*";
const TYPE_SEPARATOR = "/";
/** Longer text is refused unread, as supabase/storage does. */
const MAX_MEDIA_TYPE_LENGTH = 1000;

/** The supported media types and their `type/*` groups. */
export interface MediaTypeCatalogue {
  /** Whether `type/subtype` is a type the catalogue holds, or `type/*` a group of one. */
  has(mediaType: string): boolean;
  /** The type a file name's extension names; `null` when it names none. */
  typeOfName(name: string): string | null;
}

/** `type/subtype` in lower case without its parameters; `null` for text that is no media type. A `*` subtype only where a group may stand. */
export function parseMediaType(
  text: string,
  allowGroup = false,
): string | null {
  if (text.length > MAX_MEDIA_TYPE_LENGTH) return null;
  const match = MEDIA_TYPE.exec(text);
  if (match === null) return null;
  const type = (match[1] ?? "").toLowerCase();
  const subtype = (match[2] ?? "").toLowerCase();
  const isGroup = allowGroup && subtype === WILDCARD;
  const hasStar = type.includes(WILDCARD) || subtype.includes(WILDCARD);
  if (hasStar && !isGroup) return null;
  let offset = match[0].length;
  while (offset < text.length) {
    PARAMETER.lastIndex = offset;
    if (!PARAMETER.test(text)) return null;
    offset = PARAMETER.lastIndex;
  }
  return `${type}${TYPE_SEPARATOR}${subtype}`;
}

/** `type/*` of a media type. */
export function groupOf(mediaType: string): string {
  const type = mediaType.slice(0, mediaType.indexOf(TYPE_SEPARATOR));
  return `${type}${TYPE_SEPARATOR}${WILDCARD}`;
}

/** Whether `allowed` (types and groups) admits `mediaType`; an empty list admits any. */
export function isAdmitted(
  mediaType: string,
  allowed: readonly string[],
): boolean {
  if (!allowed.length) return true;
  return allowed.includes(mediaType) || allowed.includes(groupOf(mediaType));
}
