import mime from "mime";
import otherTypes from "mime/types/other.js";
import standardTypes from "mime/types/standard.js";
import { groupOf, type MediaTypeCatalogue } from "../application/media-types";

/** The catalogue's entries, each list sorted. */
export interface MediaTypeEntries {
  readonly types: readonly string[];
  readonly groups: readonly string[];
}

/** Every type in mime's standard and other tables (mime-db's IANA and common types), and a `type/*` group for each top-level type among them. */
export function mimeMediaTypeEntries(): MediaTypeEntries {
  const types = new Set<string>([
    ...Object.keys(standardTypes),
    ...Object.keys(otherTypes),
  ]);
  const groups = new Set([...types].map(groupOf));
  return { types: [...types].sort(), groups: [...groups].sort() };
}

/** `MediaTypeCatalogue` on `mime`, built once at start. */
export function createMimeMediaTypeCatalogue(): MediaTypeCatalogue {
  const { types, groups } = mimeMediaTypeEntries();
  const held = new Set<string>([...types, ...groups]);
  return {
    has: (mediaType) => held.has(mediaType),
    typeOfName: (name) => mime.getType(name),
  };
}
