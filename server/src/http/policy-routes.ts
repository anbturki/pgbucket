import type { PolicyTester } from "../application/policy-tester";
import {
  type PolicyUseCases,
  refuseUnlessAdmin,
} from "../application/policy-use-cases";
import type { StorageRoute } from "../application/storage-routes";
import {
  HTTP_METHOD,
  STORAGE_API_SEGMENT,
  STORAGE_OPERATION,
} from "../constants";
import { bucketNameOf } from "./bucket-model";
import { type KeyedMutationDeps, keyedMutation } from "./keyed-mutation";
import type { ListPages } from "./list-pages";
import { PolicyModel, policyRequestOf, policyTestOf } from "./policy-model";
import { STORAGE_HTTP_STATUS } from "./storage-http-status";
import { json, jsonBodyOf, storageCallOf } from "./storage-request";
import { policyView } from "./storage-views";

export interface PolicyRouteDeps extends KeyedMutationDeps {
  readonly policies: PolicyUseCases;
  readonly tester: PolicyTester;
  readonly pages: ListPages;
}

const { bucket, policy, test } = STORAGE_API_SEGMENT;

const PATTERN = {
  policies: `/${bucket}/:name/${policy}`,
  policy: `/${bucket}/:name/${policy}/:id`,
  test: `/${bucket}/:name/${policy}/${test}`,
} as const;

function listRoute(deps: PolicyRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.get,
    pattern: PATTERN.policies,
    async handle(routed) {
      refuseUnlessAdmin(routed.principal);
      const call = storageCallOf(routed, PATTERN.policies);
      const query = new URL(routed.request.url).searchParams;
      const page = deps.pages.pageOf(query, call.path);
      const listed = await deps.policies.list(call, bucketNameOf(routed), {
        after: page.after,
        limit: page.limit + 1,
      });
      const envelope = deps.pages.envelopeOf(listed.policies, page, {
        scope: call.path,
        view: (row) => policyView(row, listed.bucket),
        positionOf: (row) => row.id,
      });
      return json(STORAGE_HTTP_STATUS.ok, envelope);
    },
  };
}

function createRoute(deps: PolicyRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.policies,
    async handle(routed) {
      refuseUnlessAdmin(routed.principal);
      const bucketName = bucketNameOf(routed);
      const body = await jsonBodyOf(routed.request, PolicyModel.create);
      return keyedMutation(deps, routed, PATTERN.policies, {
        operation: STORAGE_OPERATION.policyCreate,
        body,
        run: async (tx, call) => {
          const rule = policyRequestOf(body);
          const made = await deps.policies.create(tx, call, {
            bucketName,
            rule,
          });
          const view = policyView(made.policy, made.bucket);
          return { status: STORAGE_HTTP_STATUS.created, body: view };
        },
      });
    },
  };
}

function removeRoute(deps: PolicyRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.delete,
    pattern: PATTERN.policy,
    handle(routed) {
      refuseUnlessAdmin(routed.principal);
      const target = {
        bucketName: bucketNameOf(routed),
        id: routed.params.id ?? "",
      };
      return keyedMutation(deps, routed, PATTERN.policy, {
        operation: STORAGE_OPERATION.policyDelete,
        body: null,
        run: async (tx, call) => {
          await deps.policies.remove(tx, call, target);
          return { status: STORAGE_HTTP_STATUS.noContent, body: null };
        },
      });
    },
  };
}

/** A POST that only reads: it changes nothing, so it takes no idempotency key. */
function testRoute(deps: PolicyRouteDeps): StorageRoute {
  return {
    method: HTTP_METHOD.post,
    pattern: PATTERN.test,
    async handle(routed) {
      refuseUnlessAdmin(routed.principal);
      const bucketName = bucketNameOf(routed);
      const body = await jsonBodyOf(routed.request, PolicyModel.test);
      const call = storageCallOf(routed, PATTERN.test);
      const allowed = await deps.tester(call, policyTestOf(bucketName, body));
      return json(STORAGE_HTTP_STATUS.ok, { allowed });
    },
  };
}

/** Access rules under `/storage/v1/bucket/:name/policy`: list, make and drop a bucket's rules on its files, and test them as a chosen user. A secret key alone. */
export function createPolicyRoutes(
  deps: PolicyRouteDeps,
): readonly StorageRoute[] {
  return [
    testRoute(deps),
    listRoute(deps),
    createRoute(deps),
    removeRoute(deps),
  ];
}
