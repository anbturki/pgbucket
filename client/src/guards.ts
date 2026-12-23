export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasStrings(value: Fields, keys: readonly string[]): boolean {
  return keys.every((key) => typeof value[key] === "string");
}

export function hasNumbers(value: Fields, keys: readonly string[]): boolean {
  return keys.every((key) => typeof value[key] === "number");
}

export function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return values.some((allowed) => allowed === value);
}

export function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function areTextOrNull(value: Fields, keys: readonly string[]): boolean {
  return keys.every((key) => isTextOrNull(value[key]));
}

export function isOptional<T>(
  value: unknown,
  isPresent: (present: unknown) => present is T,
): value is T | undefined {
  return value === undefined || isPresent(value);
}

export function isText(value: unknown): value is string {
  return typeof value === "string";
}

export function isFlag(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isListOf<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
): value is readonly T[] {
  return Array.isArray(value) && value.every(isItem);
}

/** `{ data: T[] }`, the envelope of an answer that is not a page. */
export function dataOf<T>(isItem: (value: unknown) => value is T) {
  return (value: unknown): value is { readonly data: readonly T[] } =>
    isFields(value) && isListOf(value.data, isItem);
}

/** `{ deleted: true }`, what a delete answers. */
export function isDeleted(value: unknown): value is { readonly deleted: true } {
  return isFields(value) && value.deleted === true;
}
