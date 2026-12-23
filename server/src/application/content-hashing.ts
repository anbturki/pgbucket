/** A stream that passes bytes through unchanged and knows their digest once it ends. */
export interface DigestingStream {
  readonly stream: TransformStream<Uint8Array, Uint8Array>;
  /** Lower-case hex SHA-256 of every byte that passed; read only after the stream ended. */
  digest(): string;
}

/** SHA-256 for request fingerprints and object bodies. */
export interface ContentHashing {
  hashText(text: string): string;
  digesting(): DigestingStream;
}

/** RFC 8785-style key order for a JSON body, so two spellings of one body share a fingerprint. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  const entries = Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, field]) => `${JSON.stringify(name)}:${canonicalJson(field)}`);
  return `{${entries.join(",")}}`;
}
