export const MS_PER_SECOND = 1000;

/** `date` with its milliseconds dropped: a JWT's `exp` holds whole seconds (RFC 7519 section 2, NumericDate), so the expiry a signed URL answers is the one its token checks. */
export function wholeSecondsOf(date: Date): Date {
  return new Date(Math.floor(date.getTime() / MS_PER_SECOND) * MS_PER_SECOND);
}
export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
