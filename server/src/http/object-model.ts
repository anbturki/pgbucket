import { z } from "zod";
import type {
  DeletePage,
  ObjectListQuery,
} from "../application/storage-tables";
import { STORAGE_API_LIMITS } from "../constants";
import { AppError, type JsonValue } from "../errors";
import type { ListPages } from "./list-pages";

/** The list filters a query names; `limit` and `cursor` are the list contract's own. */
const listFilters = z.object({
  prefix: z.string().max(STORAGE_API_LIMITS.objectNameMaxBytes).default(""),
  delimiter: z
    .string()
    .min(1)
    .max(STORAGE_API_LIMITS.delimiterMaxLength)
    .nullable()
    .default(null),
  search: z.string().max(STORAGE_API_LIMITS.searchMaxLength).default(""),
});

export type ListFilters = z.infer<typeof listFilters>;

/** The filters of `GET /object/list/:bucket`; one out of bounds is 422 with its pointer. */
export function listFiltersOf(query: URLSearchParams): ListFilters {
  const parsed = listFilters.safeParse({
    prefix: query.get("prefix") ?? undefined,
    delimiter: query.get("delimiter") ?? undefined,
    search: query.get("search") ?? undefined,
  });
  if (parsed.success) return parsed.data;
  const field = String(parsed.error.issues[0]?.path[0] ?? "");
  throw new AppError("unprocessable", {
    extensions: { pointer: `#/${field}` },
  });
}

/** The scope a cursor is bound to: the path and its filters, in name order. */
export function listScopeOf(path: string, filters: ListFilters): string {
  return [path, filters.delimiter ?? "", filters.prefix, filters.search].join(
    "\n",
  );
}

export function listQueryOf(
  filters: ListFilters,
  after: string | null,
  limit: number,
): ObjectListQuery {
  return { ...filters, after, limit };
}

const objectName = z.string().min(1).max(STORAGE_API_LIMITS.objectNameMaxBytes);

/** The JSON bodies of the object changes, by supabase/storage's field names (`moveObject.ts`, `copyObject.ts`, `deleteObjects.ts`), so its clients send them unchanged. */
export const ObjectModel = {
  transfer: z.object({
    bucketId: z.string().min(1),
    sourceKey: objectName,
    destinationBucket: z.string().min(1).optional(),
    destinationKey: objectName,
  }),
  /** The names to delete; supabase/storage calls them `prefixes`, though each is a whole name. */
  deleteMany: z.object({
    prefixes: z.array(objectName).min(1).max(STORAGE_API_LIMITS.deleteMaxNames),
  }),
} as const;

export type TransferBody = z.infer<typeof ObjectModel.transfer>;

/** One page of an empty, as asked: the page itself, its cursor's scope, and what its fingerprint covers. */
export interface EmptyAsked {
  readonly page: DeletePage;
  readonly scope: string;
  readonly fingerprint: JsonValue;
}

const emptyFilters = z.object({
  prefix: z.string().max(STORAGE_API_LIMITS.objectNameMaxBytes).default(""),
});

/** The page `POST /bucket/:name/empty?prefix&limit&cursor` asks for; a cursor names its bucket and prefix, so another's is refused. */
export function emptyPageOf(
  pages: ListPages,
  query: URLSearchParams,
  path: string,
): EmptyAsked {
  const filters = emptyFilters.safeParse({
    prefix: query.get("prefix") ?? undefined,
  });
  if (!filters.success) {
    throw new AppError("unprocessable", {
      extensions: { pointer: "#/prefix" },
    });
  }
  const { prefix } = filters.data;
  const scope = [path, prefix].join("\n");
  const { after, limit } = pages.pageOf(query, scope);
  const cursor = query.get("cursor");
  return {
    page: { prefix, after, limit },
    scope,
    fingerprint: { prefix, cursor, limit },
  };
}

/** `{ deleted, nextCursor }`: how many rows the page deleted, and where the next page starts; `null` once nothing is left to read. */
export function emptyView(
  pages: ListPages,
  asked: EmptyAsked,
  emptied: {
    readonly considered: readonly string[];
    readonly deleted: readonly unknown[];
  },
): JsonValue {
  const { nextCursor } = pages.envelopeOf(emptied.considered, asked.page, {
    scope: asked.scope,
    view: (name) => name,
    positionOf: (name) => name,
  });
  return { deleted: emptied.deleted.length, nextCursor };
}
