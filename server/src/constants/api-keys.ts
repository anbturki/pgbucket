/** Secret keys skip the access rules; publishable keys run under them; `none` is a call that sent no key. */
export const KEY_KINDS = ["secret", "publishable", "none"] as const;

export type KeyKind = (typeof KEY_KINDS)[number];

export const KEY_KIND = {
  secret: "secret",
  publishable: "publishable",
  none: "none",
} as const satisfies { readonly [Kind in KeyKind]: Kind };
