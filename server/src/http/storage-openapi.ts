import { z } from "zod";
import {
  API_KEY_HEADER,
  STORAGE_API_LIMITS,
  STORAGE_CONDITION_HEADER,
  STORAGE_DOWNLOAD_PARAMETER,
  STORAGE_LIST_DELIMITERS,
  STORAGE_OBJECT_HEADER,
  STORAGE_OPENAPI_VERSION,
  STORAGE_PATH_PREFIX,
  STORAGE_ROUTE_AUDIENCE,
  STORAGE_ROUTES,
  STORAGE_SIGNED_URL_TOKEN_PARAMETER,
  STORAGE_UPSERT_HEADER,
  type StorageRouteAudience,
  type StorageRouteName,
  type StorageRouteSpec,
} from "../constants";
import { BucketModel } from "./bucket-model";
import { MultipartModel } from "./multipart-model";
import { ObjectModel } from "./object-model";
import { PolicyModel } from "./policy-model";
import { SignedUrlModel } from "./signed-url-model";
import {
  STORAGE_ROUTE_ANSWERS,
  STORAGE_VIEW_SCHEMAS,
} from "./storage-openapi-schemas";

/** Each JSON body's request model, so the reference is the schema the server validates with. */
const JSON_BODIES: Partial<Record<StorageRouteName, z.ZodType>> = {
  createBucket: BucketModel.create,
  updateBucket: BucketModel.update,
  createPolicy: PolicyModel.create,
  testPolicy: PolicyModel.test,
  move: ObjectModel.transfer,
  copy: ObjectModel.transfer,
  removeMany: ObjectModel.deleteMany,
  createSignedUrl: SignedUrlModel.download,
  createSignedUrls: SignedUrlModel.downloads,
  createSignedUploadUrl: SignedUrlModel.upload,
  createUploadSession: MultipartModel.create,
  signUploadParts: MultipartModel.signParts,
};

const FILE_BODIES: ReadonlySet<StorageRouteName> = new Set([
  "upload",
  "uploadReplace",
  "uploadSigned",
]);

const UPSERT_ROUTES: ReadonlySet<StorageRouteName> = new Set([
  "upload",
  "copy",
  "createSignedUploadUrl",
  "createUploadSession",
]);

/** The routes whose write `If-Match` and `If-None-Match: *` judge (`writeRuleOf`, RFC 9110 section 13.1). */
const CONDITION_ROUTES: ReadonlySet<StorageRouteName> = new Set([
  "upload",
  "uploadReplace",
  "copy",
]);

const PAGE = ["limit", "cursor"] as const;
const DOWNLOAD = [STORAGE_DOWNLOAD_PARAMETER] as const;

/** The query each route reads; `limit` and `cursor` are the list contract's. */
const QUERY: Partial<Record<StorageRouteName, readonly string[]>> = {
  listBuckets: PAGE,
  listPolicies: PAGE,
  listUploadParts: PAGE,
  emptyBucket: ["prefix", ...PAGE],
  list: ["prefix", "delimiter", "search", ...PAGE],
  download: DOWNLOAD,
  downloadAuthenticated: DOWNLOAD,
  downloadPublic: DOWNLOAD,
  downloadSigned: [STORAGE_SIGNED_URL_TOKEN_PARAMETER, ...DOWNLOAD],
  uploadSigned: [STORAGE_SIGNED_URL_TOKEN_PARAMETER],
};

const REQUIRED_QUERY: ReadonlySet<string> = new Set([
  STORAGE_SIGNED_URL_TOKEN_PARAMETER,
]);

const KEYLESS_AUDIENCES: ReadonlySet<StorageRouteAudience> = new Set([
  STORAGE_ROUTE_AUDIENCE.signedUrl,
  STORAGE_ROUTE_AUDIENCE.anyone,
]);

const SECURITY_SCHEME = {
  apiKey: "apiKey",
  secretKey: "secretKey",
  userToken: "userToken",
} as const;

const PROBLEM_SCHEMA_REF = "#/components/schemas/Problem";
const PATH_PARAMETER = /[:*]([A-Za-z]+)/g;
const JSON_TYPE = "application/json";
const FILE_TYPE = "application/octet-stream";
const STRING = { type: "string" } as const;

/** A query parameter's schema where it is narrower than a string: the list contract's `limit`, the closed set of delimiters. */
const QUERY_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  limit: {
    type: "integer",
    minimum: 1,
    maximum: STORAGE_API_LIMITS.listMaxLimit,
    default: STORAGE_API_LIMITS.listDefaultLimit,
  },
  delimiter: { type: "string", enum: STORAGE_LIST_DELIMITERS },
};

/** `If-None-Match` takes only this (as S3 conditional writes do). */
const ANY_TAG = "*";

const CONDITION_HEADERS = [
  {
    name: STORAGE_CONDITION_HEADER.ifMatch,
    in: "header",
    description: "Write only over a file whose ETag is listed (`*`: any file)",
    schema: STRING,
  },
  {
    name: STORAGE_CONDITION_HEADER.ifNoneMatch,
    in: "header",
    description: "`*`: write only where no file is",
    schema: { type: "string", enum: [ANY_TAG] },
  },
] as const;

/** What an upload's headers store on the file beside its type: its caching and its custom metadata. */
const FILE_HEADERS = [
  {
    name: STORAGE_OBJECT_HEADER.cacheControl,
    in: "header",
    description:
      "Stored on the file and served on its download: `max-age=<seconds>`, `no-cache`, `no-store`, `public` or `private`, comma-separated",
    schema: STRING,
  },
  {
    name: STORAGE_OBJECT_HEADER.metadata,
    in: "header",
    description:
      "The file's custom metadata: base64 of a JSON object of text, number, boolean or null values",
    schema: STRING,
  },
] as const;

/** Keys zod adds that are not part of the schema: the dialect line (OpenAPI 3.1 sets it) and the Standard Schema handle. */
const NON_SCHEMA_KEYS = ["$schema", "~standard"] as const;

/** A zod model as JSON Schema 2020-12, the dialect OpenAPI 3.1 uses. */
function jsonSchemaOf(model: z.ZodType): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    ...z.toJSONSchema(model, { io: "input" }),
  };
  for (const key of NON_SCHEMA_KEYS) delete schema[key];
  return schema;
}

function securityOf(route: StorageRouteSpec) {
  if (KEYLESS_AUDIENCES.has(route.audience)) return [];
  if (route.audience === STORAGE_ROUTE_AUDIENCE.secretKey) {
    return [{ [SECURITY_SCHEME.secretKey]: [] }];
  }
  const { apiKey, userToken } = SECURITY_SCHEME;
  return [
    { [apiKey]: [] },
    { [userToken]: [] },
    { [apiKey]: [], [userToken]: [] },
  ];
}

function parametersOf(name: StorageRouteName, route: StorageRouteSpec) {
  const path = [...route.path.matchAll(PATH_PARAMETER)].map(([, each]) => ({
    name: each,
    in: "path",
    required: true,
    schema: STRING,
  }));
  const query = (QUERY[name] ?? []).map((each) => ({
    name: each,
    in: "query",
    required: REQUIRED_QUERY.has(each),
    schema: QUERY_SCHEMAS[each] ?? STRING,
  }));
  const upsert = UPSERT_ROUTES.has(name)
    ? [{ name: STORAGE_UPSERT_HEADER, in: "header", schema: STRING }]
    : [];
  const conditions = CONDITION_ROUTES.has(name) ? CONDITION_HEADERS : [];
  const file = FILE_BODIES.has(name) ? FILE_HEADERS : [];
  return [...path, ...query, ...upsert, ...conditions, ...file];
}

function requestBodyOf(name: StorageRouteName) {
  const model = JSON_BODIES[name];
  if (model !== undefined) {
    const content = { [JSON_TYPE]: { schema: jsonSchemaOf(model) } };
    return { requestBody: { required: true, content } };
  }
  if (!FILE_BODIES.has(name)) return {};
  return { requestBody: { required: true, content: { [FILE_TYPE]: {} } } };
}

const REFUSED = {
  description: "Refused",
  content: {
    "application/problem+json": { schema: { $ref: PROBLEM_SCHEMA_REF } },
  },
};
const DONE = { "200": { description: "Done" } };

/** The view a route answers under each of its statuses, or a bare "Done". */
function successesOf(name: StorageRouteName) {
  const answer = STORAGE_ROUTE_ANSWERS[name];
  if (answer === undefined) return DONE;
  const content = { [JSON_TYPE]: { schema: answer.schema } };
  const successes: Record<string, unknown> = {};
  for (const status of answer.statuses) {
    successes[String(status)] = { description: "Done", content };
  }
  return successes;
}

function operationOf(name: StorageRouteName, route: StorageRouteSpec) {
  return {
    operationId: name,
    summary: route.summary,
    parameters: parametersOf(name, route),
    ...requestBodyOf(name),
    security: securityOf(route),
    responses: { ...successesOf(name), default: REFUSED },
  };
}

function isRouteName(name: string): name is StorageRouteName {
  return name in STORAGE_ROUTES;
}

function pathsOf() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [name, route] of Object.entries(STORAGE_ROUTES)) {
    if (!isRouteName(name)) continue;
    const path = route.path.replaceAll(PATH_PARAMETER, "{$1}");
    const item = paths[path] ?? {};
    item[route.method.toLowerCase()] = operationOf(name, route);
    paths[path] = item;
  }
  return paths;
}

/** RFC 9457 problem details, as every refusal is sent. */
const PROBLEM_SCHEMA = {
  type: "object",
  required: ["type", "title", "status", "code"],
  properties: {
    type: STRING,
    title: STRING,
    status: { type: "integer" },
    detail: STRING,
    instance: STRING,
    code: STRING,
  },
};

const COMPONENTS = {
  securitySchemes: {
    [SECURITY_SCHEME.apiKey]: {
      type: "apiKey",
      in: "header",
      name: API_KEY_HEADER,
    },
    [SECURITY_SCHEME.secretKey]: {
      type: "apiKey",
      in: "header",
      name: API_KEY_HEADER,
    },
    [SECURITY_SCHEME.userToken]: { type: "http", scheme: "bearer" },
  },
  schemas: { Problem: PROBLEM_SCHEMA, ...STORAGE_VIEW_SCHEMAS },
};

/** The OpenAPI 3.1 reference of the storage routes served at `origin`. */
export function storageOpenApiDocumentOf(origin: string) {
  return {
    openapi: STORAGE_OPENAPI_VERSION,
    info: { title: "Storage", version: STORAGE_PATH_PREFIX.split("/").at(-1) },
    servers: [{ url: `${origin}${STORAGE_PATH_PREFIX}` }],
    paths: pathsOf(),
    components: COMPONENTS,
  };
}
