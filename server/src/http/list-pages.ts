import { z } from "zod";
import type { ContentHashing } from "../application/content-hashing";
import { STORAGE_API_LIMITS } from "../constants";
import { AppError } from "../errors";

/** How much of the scope's hash a cursor carries: enough that a cursor read under another list or filter is refused. */
const SCOPE_TAG_LENGTH = 16;
const ENCODING = "base64url";

const cursorSchema = z.strictObject({ s: z.string(), a: z.string() });

const limitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(STORAGE_API_LIMITS.listMaxLimit);

/** How a page's rows become its envelope: the list's scope, each row's view, and the position a cursor resumes after. */
export interface EnvelopeShape<T, V> {
  readonly scope: string;
  readonly view: (row: T) => V;
  readonly positionOf: (row: T) => string;
}

/** A cursor's JSON, or `null` for text that is none. */
function decodedCursorOf(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, ENCODING).toString());
  } catch {
    return null;
  }
}

export interface ListPage {
  /** The position the cursor names; `null` for the first page. */
  readonly after: string | null;
  readonly limit: number;
}

/** Lists: `limit` and an opaque `cursor`, `{ data, nextCursor }`, `nextCursor: null` only at the end. The cursor holds the last position and a tag of its list's scope (the path and its filters), unsigned: it never widens what the caller may read, since every page is read again under the caller's row level security. */
export function createListPages(hashing: ContentHashing) {
  const tagOf = (scope: string) =>
    hashing.hashText(scope).slice(0, SCOPE_TAG_LENGTH);

  function pageOf(query: URLSearchParams, scope: string): ListPage {
    const sentLimit = query.get("limit");
    const limit = limitSchema.safeParse(
      sentLimit ?? STORAGE_API_LIMITS.listDefaultLimit,
    );
    if (!limit.success)
      throw new AppError("unprocessable", {
        extensions: { pointer: "#/limit" },
      });
    const cursor = query.get("cursor");
    if (cursor === null) return { after: null, limit: limit.data };
    const decoded = cursorSchema.safeParse(decodedCursorOf(cursor));
    if (!decoded.success || decoded.data.s !== tagOf(scope)) {
      throw new AppError("cursor_invalid");
    }
    return { after: decoded.data.a, limit: limit.data };
  }

  function cursorOf(scope: string, position: string): string {
    const text = JSON.stringify({ s: tagOf(scope), a: position });
    return Buffer.from(text).toString(ENCODING);
  }

  /** `{ data, nextCursor }` from `limit + 1` rows read: the extra row only says a next page exists. */
  function envelopeOf<T, V>(
    rows: readonly T[],
    page: ListPage,
    shape: EnvelopeShape<T, V>,
  ) {
    const shown = rows.slice(0, page.limit);
    const last = shown.at(-1);
    const hasMore = rows.length > page.limit && last !== undefined;
    const nextCursor = hasMore
      ? cursorOf(shape.scope, shape.positionOf(last))
      : null;
    return { data: shown.map(shape.view), nextCursor };
  }

  return { pageOf, envelopeOf };
}

export type ListPages = ReturnType<typeof createListPages>;
