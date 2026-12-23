import { HTTP_METHOD, type HttpMethod } from "./http";
import {
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
  type StorageOperation,
} from "./storage-api";

/** Who may call a route: any API key or signed-in user, a secret key alone, or anyone at all, for a public file or the holder of a signed URL. */
export const STORAGE_ROUTE_AUDIENCES = [
  "api_key",
  "secret_key",
  "signed_url",
  "anyone",
] as const;

export type StorageRouteAudience = (typeof STORAGE_ROUTE_AUDIENCES)[number];

export const STORAGE_ROUTE_AUDIENCE = {
  apiKey: "api_key",
  secretKey: "secret_key",
  signedUrl: "signed_url",
  anyone: "anyone",
} as const satisfies { readonly [Key: string]: StorageRouteAudience };

/** One storage route under `STORAGE_PATH_PREFIX`: `:name` is one path segment, `*name`, only last, one or more (an object's name). */
export interface StorageRouteSpec {
  readonly method: HttpMethod;
  readonly path: string;
  /** What a policy reads as `storage.operation()`; `null` for a route that runs none (the policy tester). */
  readonly operation: StorageOperation | null;
  readonly audience: StorageRouteAudience;
  readonly summary: string;
}

const {
  bucket,
  object,
  empty,
  public: publicSegment,
  authenticated,
  info,
  list,
  move,
  copy,
  policy,
  test,
  sign,
  upload,
  signingKey,
  rotate,
  multipart,
  parts,
  complete,
} = STORAGE_API_SEGMENT;
const TARGET = ":bucket/*name";
const SESSION = `/${upload}/${multipart}/:id`;
const { get, head, post, put, delete: remove } = HTTP_METHOD;
const { anyone, apiKey, secretKey, signedUrl } = STORAGE_ROUTE_AUDIENCE;
const OP = STORAGE_OPERATION;

/** Every route the server serves: the client builds its paths from it and the OpenAPI document lists it. */
export const STORAGE_ROUTES = {
  createBucket: {
    method: post,
    path: `/${bucket}`,
    operation: OP.bucketCreate,
    audience: apiKey,
    summary: "Create a bucket",
  },
  listBuckets: {
    method: get,
    path: `/${bucket}`,
    operation: OP.bucketList,
    audience: apiKey,
    summary: "List buckets",
  },
  getBucket: {
    method: get,
    path: `/${bucket}/:name`,
    operation: OP.bucketGet,
    audience: apiKey,
    summary: "Read a bucket",
  },
  updateBucket: {
    method: put,
    path: `/${bucket}/:name`,
    operation: OP.bucketUpdate,
    audience: apiKey,
    summary: "Change a bucket's settings",
  },
  deleteBucket: {
    method: remove,
    path: `/${bucket}/:name`,
    operation: OP.bucketDelete,
    audience: apiKey,
    summary: "Delete an empty bucket",
  },
  emptyBucket: {
    method: post,
    path: `/${bucket}/:name/${empty}`,
    operation: OP.bucketEmpty,
    audience: apiKey,
    summary: "Delete one page of a bucket's files",
  },
  listPolicies: {
    method: get,
    path: `/${bucket}/:name/${policy}`,
    operation: OP.policyList,
    audience: secretKey,
    summary: "List a bucket's policies",
  },
  createPolicy: {
    method: post,
    path: `/${bucket}/:name/${policy}`,
    operation: OP.policyCreate,
    audience: secretKey,
    summary: "Add a policy",
  },
  deletePolicy: {
    method: remove,
    path: `/${bucket}/:name/${policy}/:id`,
    operation: OP.policyDelete,
    audience: secretKey,
    summary: "Remove a policy",
  },
  testPolicy: {
    method: post,
    path: `/${bucket}/:name/${policy}/${test}`,
    operation: null,
    audience: secretKey,
    summary: "Test a bucket's policies as a chosen user",
  },
  upload: {
    method: post,
    path: `/${object}/${TARGET}`,
    operation: OP.objectUpload,
    audience: apiKey,
    summary: "Upload a file",
  },
  uploadReplace: {
    method: put,
    path: `/${object}/${TARGET}`,
    operation: OP.objectUploadUpdate,
    audience: apiKey,
    summary: "Upload a file, replacing one of the same name",
  },
  download: {
    method: get,
    path: `/${object}/${TARGET}`,
    operation: OP.objectGetAuthenticated,
    audience: apiKey,
    summary: "Download a file",
  },
  downloadHead: {
    method: head,
    path: `/${object}/${TARGET}`,
    operation: OP.objectGetAuthenticated,
    audience: apiKey,
    summary: "Read a file's headers",
  },
  downloadAuthenticated: {
    method: get,
    path: `/${object}/${authenticated}/${TARGET}`,
    operation: OP.objectGetAuthenticated,
    audience: apiKey,
    summary: "Download a file under its bucket's policies",
  },
  downloadAuthenticatedHead: {
    method: head,
    path: `/${object}/${authenticated}/${TARGET}`,
    operation: OP.objectGetAuthenticated,
    audience: apiKey,
    summary: "Read a file's headers under its bucket's policies",
  },
  downloadPublic: {
    method: get,
    path: `/${object}/${publicSegment}/${TARGET}`,
    operation: OP.objectGetPublic,
    audience: anyone,
    summary: "Download a file of a public bucket",
  },
  downloadPublicHead: {
    method: head,
    path: `/${object}/${publicSegment}/${TARGET}`,
    operation: OP.objectGetPublic,
    audience: anyone,
    summary: "Read the headers of a public bucket's file",
  },
  info: {
    method: get,
    path: `/${object}/${info}/${TARGET}`,
    operation: OP.objectInfoAuthenticated,
    audience: apiKey,
    summary: "Read a file's details",
  },
  infoAuthenticated: {
    method: get,
    path: `/${object}/${info}/${authenticated}/${TARGET}`,
    operation: OP.objectInfoAuthenticated,
    audience: apiKey,
    summary: "Read a file's details under its bucket's policies",
  },
  infoPublic: {
    method: get,
    path: `/${object}/${info}/${publicSegment}/${TARGET}`,
    operation: OP.objectInfoPublic,
    audience: anyone,
    summary: "Read the details of a public bucket's file",
  },
  list: {
    method: get,
    path: `/${object}/${list}/:bucket`,
    operation: OP.objectList,
    audience: apiKey,
    summary: "List a bucket's files and folders",
  },
  move: {
    method: post,
    path: `/${object}/${move}`,
    operation: OP.objectMove,
    audience: apiKey,
    summary: "Move or rename a file",
  },
  copy: {
    method: post,
    path: `/${object}/${copy}`,
    operation: OP.objectCopy,
    audience: apiKey,
    summary: "Copy a file",
  },
  remove: {
    method: remove,
    path: `/${object}/${TARGET}`,
    operation: OP.objectDelete,
    audience: apiKey,
    summary: "Delete a file",
  },
  removeMany: {
    method: remove,
    path: `/${object}/:bucket`,
    operation: OP.objectDeleteMany,
    audience: apiKey,
    summary: "Delete files by name",
  },
  createSignedUrl: {
    method: post,
    path: `/${object}/${sign}/${TARGET}`,
    operation: OP.objectSign,
    audience: apiKey,
    summary: "Sign a download URL",
  },
  createSignedUrls: {
    method: post,
    path: `/${object}/${sign}/:bucket`,
    operation: OP.objectSignMany,
    audience: apiKey,
    summary: "Sign download URLs for several files",
  },
  downloadSigned: {
    method: get,
    path: `/${object}/${sign}/${TARGET}`,
    operation: OP.objectGetSigned,
    audience: signedUrl,
    summary: "Download through a signed URL",
  },
  createSignedUploadUrl: {
    method: post,
    path: `/${object}/${upload}/${sign}/${TARGET}`,
    operation: OP.objectSignUploadUrl,
    audience: apiKey,
    summary: "Sign an upload URL",
  },
  uploadSigned: {
    method: put,
    path: `/${object}/${upload}/${sign}/${TARGET}`,
    operation: OP.objectUploadSigned,
    audience: signedUrl,
    summary: "Upload through a signed URL",
  },
  rotateSigningKey: {
    method: post,
    path: `/${signingKey}/${rotate}`,
    operation: OP.signingKeyRotate,
    audience: secretKey,
    summary: "Rotate the key that signs URLs, refusing every URL signed before",
  },
  createUploadSession: {
    method: post,
    path: `/${upload}/${multipart}`,
    operation: OP.multipartCreate,
    audience: apiKey,
    summary: "Start a resumable upload",
  },
  getUploadSession: {
    method: get,
    path: SESSION,
    operation: OP.multipartGet,
    audience: apiKey,
    summary: "Read a resumable upload's details",
  },
  signUploadParts: {
    method: post,
    path: `${SESSION}/${parts}`,
    operation: OP.multipartSignParts,
    audience: apiKey,
    summary: "Sign the URLs a resumable upload's parts are sent to",
  },
  listUploadParts: {
    method: get,
    path: `${SESSION}/${parts}`,
    operation: OP.multipartListParts,
    audience: apiKey,
    summary: "List the parts a resumable upload holds",
  },
  completeUploadSession: {
    method: post,
    path: `${SESSION}/${complete}`,
    operation: OP.multipartComplete,
    audience: apiKey,
    summary: "Finish a resumable upload into one file",
  },
  abortUploadSession: {
    method: remove,
    path: SESSION,
    operation: OP.multipartAbort,
    audience: apiKey,
    summary: "Cancel a resumable upload",
  },
} as const satisfies { readonly [Name: string]: StorageRouteSpec };

export type StorageRouteName = keyof typeof STORAGE_ROUTES;

/** The path of the OpenAPI document of `STORAGE_ROUTES`, under `STORAGE_PATH_PREFIX`. */
export const STORAGE_OPENAPI_PATH = "/openapi.json";

/** One OpenAPI version across the published API references. */
export const STORAGE_OPENAPI_VERSION = "3.1.1";

/** Where a resumable upload stands: sending, held by the caller, its file written, given up by the caller, or stopped by a refusal or a failed part (`resume()` picks it up from the parts already held). */
export const STORAGE_UPLOAD_TASK_STATES = [
  "running",
  "paused",
  "success",
  "canceled",
  "error",
] as const;

export type StorageUploadTaskState =
  (typeof STORAGE_UPLOAD_TASK_STATES)[number];

export const STORAGE_UPLOAD_TASK_STATE = {
  running: "running",
  paused: "paused",
  success: "success",
  canceled: "canceled",
  error: "error",
} as const satisfies {
  readonly [State in StorageUploadTaskState]: State;
};
