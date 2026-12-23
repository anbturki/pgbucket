import type { StorageSettings } from "../constants";
import type { DatabasePool } from "./database-pool";
import type { StoragePrincipal } from "./principal";

/** Each named part of a matched path, percent-decoded. */
export type RouteParams = Readonly<Record<string, string>>;

/** One admitted call and the caller it runs as. */
export interface RoutedCall {
  readonly request: Request;
  /** The path under `STORAGE_PATH_PREFIX`, `/` for the prefix itself. */
  readonly path: string;
  readonly principal: StoragePrincipal;
  readonly settings: StorageSettings;
  /** The database role the server connects as. */
  readonly login: string;
  readonly pool: DatabasePool;
  readonly params: RouteParams;
}

/**
 * One storage operation: a method and a path pattern under the prefix.
 * `:name` takes one segment; `*name`, last, takes one or more, joined by `/`
 * (an object's name).
 */
export interface StorageRoute {
  readonly method: string;
  readonly pattern: string;
  /** Answers a call with no key and no user token: a public file, or a signed URL whose token is the whole right to it. */
  readonly keyless?: true;
  handle(call: RoutedCall): Promise<Response>;
}

const SEPARATOR = "/";
const ONE_SEGMENT = ":";
const REST_SEGMENTS = "*";

function decoded(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function restOf(segments: readonly string[]): string | null {
  const parts = segments.map(decoded);
  if (!parts.length || parts.some((part) => part === null)) return null;
  return parts.join(SEPARATOR);
}

/** What one pattern part takes from its segment: `{}` for a literal that matches, its named value for `:name`; `null` for no match. */
function segmentParams(
  part: string,
  segment: string | undefined,
): RouteParams | null {
  if (segment === undefined) return null;
  if (!part.startsWith(ONE_SEGMENT)) return segment === part ? {} : null;
  const value = decoded(segment);
  if (value === null || value === "") return null;
  return { [part.slice(ONE_SEGMENT.length)]: value };
}

/** The params `pattern` takes from `path`; `null` when it does not match, or a segment is not valid percent-encoding. */
export function matchRoute(pattern: string, path: string): RouteParams | null {
  const wanted = pattern.split(SEPARATOR);
  const given = path.split(SEPARATOR);
  let params: RouteParams = {};
  for (const [at, part] of wanted.entries()) {
    if (part.startsWith(REST_SEGMENTS)) {
      const rest = restOf(given.slice(at));
      if (rest === null) return null;
      return { ...params, [part.slice(REST_SEGMENTS.length)]: rest };
    }
    const taken = segmentParams(part, given[at]);
    if (taken === null) return null;
    params = { ...params, ...taken };
  }
  return wanted.length === given.length ? params : null;
}
