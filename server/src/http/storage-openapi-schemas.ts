import {
  STORAGE_BUCKET_ACCESS_LEVELS,
  STORAGE_LIST_ENTRY_KIND,
  STORAGE_POLICY_OPERATIONS,
  STORAGE_POLICY_ROLES,
  STORAGE_POLICY_TEMPLATES,
  type StorageRouteName,
} from "../constants";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";

const STRING = { type: "string" } as const;
const INTEGER = { type: "integer" } as const;
const TIME = { type: "string", format: "date-time" } as const;
const NULLABLE_STRING = { type: ["string", "null"] } as const;
const STRINGS = { type: "array", items: STRING } as const;

/** The component names the responses point at. */
export const STORAGE_SCHEMA = {
  bucket: "Bucket",
  object: "Object",
  policy: "Policy",
  listEntry: "ListEntry",
} as const;
type StorageSchemaName = (typeof STORAGE_SCHEMA)[keyof typeof STORAGE_SCHEMA];

const refOf = (name: StorageSchemaName) => ({
  $ref: `#/components/schemas/${name}`,
});

function objectOf(properties: Record<string, unknown>) {
  return {
    type: "object",
    required: Object.keys(properties),
    properties,
  };
}

/** `http/storage-views.ts`'s answers as JSON Schema: a bucket, an object's facts, an access rule, a list entry. */
export const STORAGE_VIEW_SCHEMAS = {
  [STORAGE_SCHEMA.bucket]: objectOf({
    id: STRING,
    name: STRING,
    owner_id: NULLABLE_STRING,
    access_level: { type: "string", enum: STORAGE_BUCKET_ACCESS_LEVELS },
    file_size_limit: { type: ["integer", "null"] },
    allowed_mime_types: STRINGS,
    cors_origins: STRINGS,
    created_at: TIME,
    updated_at: TIME,
  }),
  [STORAGE_SCHEMA.object]: objectOf({
    id: STRING,
    bucket: STRING,
    name: STRING,
    owner_id: NULLABLE_STRING,
    size: INTEGER,
    mime_type: STRING,
    etag: STRING,
    sha256: STRING,
    cache_control: NULLABLE_STRING,
    user_metadata: {
      type: ["object", "null"],
      additionalProperties: {
        type: ["string", "number", "boolean", "null"],
      },
    },
    version: INTEGER,
    created_at: TIME,
    updated_at: TIME,
  }),
  [STORAGE_SCHEMA.policy]: objectOf({
    id: STRING,
    bucket: STRING,
    template: { type: "string", enum: STORAGE_POLICY_TEMPLATES },
    operation: { type: "string", enum: STORAGE_POLICY_OPERATIONS },
    roles: {
      type: "array",
      items: { type: "string", enum: STORAGE_POLICY_ROLES },
    },
    expression: STRING,
  }),
  [STORAGE_SCHEMA.listEntry]: {
    oneOf: [
      objectOf({
        kind: { const: STORAGE_LIST_ENTRY_KIND.folder },
        name: STRING,
      }),
      {
        allOf: [
          objectOf({ kind: { const: STORAGE_LIST_ENTRY_KIND.object } }),
          refOf(STORAGE_SCHEMA.object),
        ],
      },
    ],
  },
} as const satisfies Record<StorageSchemaName, unknown>;

/** The list contract's envelope around `item`. */
function pageOf(item: StorageSchemaName) {
  return objectOf({
    data: { type: "array", items: refOf(item) },
    nextCursor: NULLABLE_STRING,
  });
}

interface Answer {
  readonly statuses: readonly number[];
  readonly schema: Record<string, unknown>;
}

const { ok, created } = STORAGE_HTTP_STATUS;
const NEW_OR_REPLACED = [created, ok] as const;
const bucket = refOf(STORAGE_SCHEMA.bucket);
const object = refOf(STORAGE_SCHEMA.object);
const policy = refOf(STORAGE_SCHEMA.policy);

/** What each route that answers a view sends, and under which statuses; the rest stay "Done". */
export const STORAGE_ROUTE_ANSWERS: Partial<Record<StorageRouteName, Answer>> =
  {
    createBucket: { statuses: [created], schema: bucket },
    listBuckets: { statuses: [ok], schema: pageOf(STORAGE_SCHEMA.bucket) },
    getBucket: { statuses: [ok], schema: bucket },
    updateBucket: { statuses: [ok], schema: bucket },
    listPolicies: { statuses: [ok], schema: pageOf(STORAGE_SCHEMA.policy) },
    createPolicy: { statuses: [created], schema: policy },
    upload: { statuses: NEW_OR_REPLACED, schema: object },
    uploadReplace: { statuses: NEW_OR_REPLACED, schema: object },
    uploadSigned: { statuses: NEW_OR_REPLACED, schema: object },
    completeUploadSession: { statuses: NEW_OR_REPLACED, schema: object },
    info: { statuses: [ok], schema: object },
    infoAuthenticated: { statuses: [ok], schema: object },
    infoPublic: { statuses: [ok], schema: object },
    list: { statuses: [ok], schema: pageOf(STORAGE_SCHEMA.listEntry) },
    move: { statuses: [ok], schema: object },
    copy: { statuses: [ok], schema: object },
    removeMany: {
      statuses: [ok],
      schema: objectOf({ deleted: { type: "array", items: object } }),
    },
  };
