import type { UploadAnswerOf } from "../application/object-uploads";
import { refuseUnlessAdmin } from "../application/policy-use-cases";
import type { SignedUrlClaims } from "../application/signed-url-tokens";
import type {
  SignedTarget,
  SignedUrlUses,
} from "../application/signed-url-uses";
import type { SignedUrls } from "../application/signed-urls";
import type { RoutedCall, StorageRoute } from "../application/storage-routes";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
  STORAGE_SIGNED_URL_TOKEN_PARAMETER,
} from "../constants";
import { downloadResponseOf } from "./download-response";
import { type KeyedMutationDeps, keyedMutation } from "./keyed-mutation";
import { rangeAskedOf, uploadFieldsOf, upsertAskedOf } from "./object-headers";
import { SignedUrlModel } from "./signed-url-model";
import {
  batchView,
  signedDownloadView,
  signedUploadView,
  signedUrlOf,
} from "./signed-url-views";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";
import {
  answerResponse,
  json,
  jsonBodyOf,
  storageCallOf,
} from "./storage-request";
import { objectView } from "./storage-views";

export interface SignedUrlRouteDeps extends KeyedMutationDeps {
  readonly signing: SignedUrls;
  readonly uses: SignedUrlUses;
  readonly publicUrl: string;
}

const { object, sign, upload, signingKey, rotate } = STORAGE_API_SEGMENT;
const TARGET = ":bucket/*name";

/** supabase/storage's signed URL paths (`object/sign`, `object/upload/sign`); `sign` and `upload` are names no bucket may take. */
const PATTERN = {
  sign: `/${object}/${sign}/${TARGET}`,
  signMany: `/${object}/${sign}/:bucket`,
  uploadSign: `/${object}/${upload}/${sign}/${TARGET}`,
  rotate: `/${signingKey}/${rotate}`,
} as const;

/** Never let a page read from a signed URL hand its token on in a `Referer` (W3C Referrer Policy). */
const REFERRER_POLICY_HEADER = "referrer-policy";
const NO_REFERRER = "no-referrer";

function targetOf(routed: RoutedCall): SignedTarget {
  return {
    bucketName: routed.params.bucket ?? "",
    objectName: routed.params.name ?? "",
  };
}

/** The token a signed URL carries; an absent one is no token at all, refused as invalid by the check. */
function tokenOf(routed: RoutedCall): string {
  const query = new URL(routed.request.url).searchParams;
  return query.get(STORAGE_SIGNED_URL_TOKEN_PARAMETER) ?? "";
}

function signRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.sign,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, SignedUrlModel.download);
      const call = storageCallOf(routed, PATTERN.sign);
      const target = targetOf(routed);
      const seconds = body.expires_in_seconds ?? null;
      const signed = await deps.signing.signDownload(call, target, seconds);
      const url = signedUrlOf(deps.publicUrl, PATTERN.sign, target, signed);
      return json(STORAGE_HTTP_STATUS.ok, signedDownloadView(url, signed));
    },
  };
}

function signManyRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.signMany,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, SignedUrlModel.downloads);
      const call = storageCallOf(routed, PATTERN.signMany);
      const bucketName = routed.params.bucket ?? "";
      const batch = { bucketName, names: body.paths };
      const seconds = body.expires_in_seconds ?? null;
      const signed = await deps.signing.signDownloads(call, batch, seconds);
      const urlOf = (target: SignedTarget, token: { readonly token: string }) =>
        signedUrlOf(deps.publicUrl, PATTERN.sign, target, token);
      return json(STORAGE_HTTP_STATUS.ok, batchView(bucketName, signed, urlOf));
    },
  };
}

function signUploadRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.uploadSign,
    async handle(routed) {
      const body = await jsonBodyOf(routed.request, SignedUrlModel.upload);
      const call = storageCallOf(routed, PATTERN.uploadSign);
      const target = targetOf(routed);
      const signed = await deps.signing.signUpload(call, target, {
        upload: {
          upsert: upsertAskedOf(routed.request),
          contentType: body.content_type ?? null,
          maxSizeBytes: body.max_size_bytes ?? null,
        },
        seconds: body.expires_in_seconds ?? null,
      });
      const url = signedUrlOf(
        deps.publicUrl,
        PATTERN.uploadSign,
        target,
        signed,
      );
      return json(
        STORAGE_HTTP_STATUS.ok,
        signedUploadView(url, signed, body.content_type ?? null),
      );
    },
  };
}

function signedDownloadRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern: PATTERN.sign,
    keyless: true,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.sign);
      const opening = { token: tokenOf(routed), target: targetOf(routed) };
      const asked = rangeAskedOf(routed.request.headers.get("range"));
      const download = await deps.uses.download(call, opening, asked);
      const query = new URL(routed.request.url).searchParams;
      const response = downloadResponseOf(download, {
        query,
        publicCacheSeconds: null,
      });
      response.headers.set(REFERRER_POLICY_HEADER, NO_REFERRER);
      return response;
    },
  };
}

/** An upload URL that creates answers 201, one that replaces 200, as a plain upload does. */
function uploadAnswerOf(claims: SignedUrlClaims): UploadAnswerOf {
  const status = claims.upsert
    ? STORAGE_HTTP_STATUS.ok
    : STORAGE_HTTP_STATUS.created;
  return (stored, bucket) => ({ status, body: objectView(stored, bucket) });
}

function signedUploadRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.put,
    pattern: PATTERN.uploadSign,
    keyless: true,
    async handle(routed) {
      const call = storageCallOf(routed, PATTERN.uploadSign);
      const { request } = routed;
      const sent = {
        target: targetOf(routed),
        token: tokenOf(routed),
        ...uploadFieldsOf(request),
        body: request.body ?? new Blob([]).stream(),
      };
      const answer = await deps.uses.upload(call, sent, uploadAnswerOf);
      return answerResponse(answer);
    },
  };
}

function rotateRoute(deps: SignedUrlRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.rotate,
    handle(routed) {
      refuseUnlessAdmin(routed.principal);
      return keyedMutation(deps, routed, PATTERN.rotate, {
        operation: STORAGE_OPERATION.signingKeyRotate,
        body: null,
        run: async (tx) => {
          const rotatedAt = await deps.signing.rotate(tx);
          const body = { rotated_at: rotatedAt.toISOString() };
          return { status: STORAGE_HTTP_STATUS.ok, body };
        },
      });
    },
  };
}

/** Placed before the objects routes, whose `:bucket` would take `sign` and `upload`. */
export function createSignedUrlRoutes(
  deps: SignedUrlRouteDeps,
): readonly StorageRoute[] {
  return [
    signRoute(deps),
    signedDownloadRoute(deps),
    signManyRoute(deps),
    signUploadRoute(deps),
    signedUploadRoute(deps),
    rotateRoute(deps),
  ];
}
