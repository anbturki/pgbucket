/** The access rules a bucket's files can have: `owner_folder` lets a signed-in user reach files under a first folder named by their own user id, `owner_only` lets a signed-in user reach only the files they uploaded, `public_read` lets anyone read, `signed_in` lets any signed-in user, and `custom` takes a condition of your own. */
export const STORAGE_POLICY_TEMPLATES = [
  "owner_folder",
  "owner_only",
  "public_read",
  "signed_in",
  "custom",
] as const;

export type StoragePolicyTemplate = (typeof STORAGE_POLICY_TEMPLATES)[number];

export const STORAGE_POLICY_TEMPLATE = {
  ownerFolder: "owner_folder",
  ownerOnly: "owner_only",
  publicRead: "public_read",
  signedIn: "signed_in",
  custom: "custom",
} as const satisfies Record<string, StoragePolicyTemplate>;

/** What a rule allows on a file, by the SQL command it guards: reading (download, info and list), uploading, replacing, deleting. */
export const STORAGE_POLICY_OPERATIONS = [
  "select",
  "insert",
  "update",
  "delete",
] as const;

export type StoragePolicyOperation = (typeof STORAGE_POLICY_OPERATIONS)[number];

export const STORAGE_POLICY_OPERATION = {
  select: "select",
  insert: "insert",
  update: "update",
  delete: "delete",
} as const satisfies { readonly [Op in StoragePolicyOperation]: Op };

/** Who a rule applies to: a caller with no user, or a signed-in user. */
export const STORAGE_POLICY_ROLES = ["anon", "authenticated"] as const;

export type StoragePolicyRole = (typeof STORAGE_POLICY_ROLES)[number];

export const STORAGE_POLICY_ROLE = {
  anon: "anon",
  authenticated: "authenticated",
} as const satisfies { readonly [Role in StoragePolicyRole]: Role };

/** What a template fixes: the condition (`null` for a custom one, which the request brings), the operations it may guard, and the roles it applies to (a custom one's only when the request names none). */
export interface StoragePolicyTemplateShape {
  readonly condition: string | null;
  readonly operations: readonly StoragePolicyOperation[];
  readonly roles: readonly StoragePolicyRole[];
}

/** Each template's shape. A user is compared by the token's `sub` as text, so ids that are not UUIDs work as well. */
export const STORAGE_POLICY_TEMPLATE_SHAPES: Readonly<
  Record<StoragePolicyTemplate, StoragePolicyTemplateShape>
> = {
  [STORAGE_POLICY_TEMPLATE.ownerFolder]: {
    condition: "(storage.foldername(name))[1] = (auth.jwt() ->> 'sub')",
    operations: STORAGE_POLICY_OPERATIONS,
    roles: [STORAGE_POLICY_ROLE.authenticated],
  },
  [STORAGE_POLICY_TEMPLATE.ownerOnly]: {
    condition: "owner_id = (auth.jwt() ->> 'sub')",
    operations: STORAGE_POLICY_OPERATIONS,
    roles: [STORAGE_POLICY_ROLE.authenticated],
  },
  [STORAGE_POLICY_TEMPLATE.publicRead]: {
    condition: "true",
    operations: [STORAGE_POLICY_OPERATION.select],
    roles: [STORAGE_POLICY_ROLE.anon, STORAGE_POLICY_ROLE.authenticated],
  },
  [STORAGE_POLICY_TEMPLATE.signedIn]: {
    condition: "true",
    operations: STORAGE_POLICY_OPERATIONS,
    roles: [STORAGE_POLICY_ROLE.authenticated],
  },
  [STORAGE_POLICY_TEMPLATE.custom]: {
    condition: null,
    operations: STORAGE_POLICY_OPERATIONS,
    roles: [STORAGE_POLICY_ROLE.authenticated],
  },
};

/** Why a rule was refused, sent as the problem's `reason`. */
export const STORAGE_POLICY_REFUSALS = [
  "too_long",
  "character_not_allowed",
  "name_not_allowed",
  "operator_not_allowed",
  "template_operation",
  "template_expression",
  "template_roles",
  "unbalanced",
  "role_user_mismatch",
  "not_valid",
] as const;

export type StoragePolicyRefusal = (typeof STORAGE_POLICY_REFUSALS)[number];

export const STORAGE_POLICY_REFUSAL = {
  tooLong: "too_long",
  characterNotAllowed: "character_not_allowed",
  nameNotAllowed: "name_not_allowed",
  operatorNotAllowed: "operator_not_allowed",
  templateOperation: "template_operation",
  templateExpression: "template_expression",
  templateRoles: "template_roles",
  unbalanced: "unbalanced",
  roleUserMismatch: "role_user_mismatch",
  notValid: "not_valid",
} as const satisfies Record<string, StoragePolicyRefusal>;

/** Every rule the server makes on `storage.objects` is named `<prefix><bucket id, 32 hex><separator><rule id>`, so a list reads exactly one bucket's. The rule id is 12 hex of its creation time in milliseconds and 6 random hex, so a later rule sorts after an earlier one; the whole name stays within PostgreSQL's 63 bytes (NAMEDATALEN - 1). */
export const STORAGE_POLICY_NAME = {
  prefix: "storage_rls_",
  separator: "_",
  idPattern: "^[0-9a-f]{18}$",
  idTimeHexLength: 12,
  idRandomHexLength: 6,
} as const;

export const STORAGE_POLICY_LIMITS = {
  expressionMaxLength: 2048,
  expressionMaxNesting: 32,
  userIdMaxLength: 255,
} as const;

/** The claims the rule tester takes. A real call passes on every claim of the user's token. */
export const STORAGE_POLICY_CLAIMS = [
  "sub",
  "session_id",
  "aal",
  "email",
  "phone",
  "is_anonymous",
  "amr",
  "app_metadata",
  "user_metadata",
  "client_id",
  "scope",
] as const;

export type StoragePolicyClaim = (typeof STORAGE_POLICY_CLAIMS)[number];

export const STORAGE_POLICY_CLAIM = {
  sub: "sub",
  sessionId: "session_id",
  aal: "aal",
  email: "email",
  phone: "phone",
  isAnonymous: "is_anonymous",
  amr: "amr",
  appMetadata: "app_metadata",
  userMetadata: "user_metadata",
  clientId: "client_id",
  scope: "scope",
} as const satisfies Record<string, StoragePolicyClaim>;
