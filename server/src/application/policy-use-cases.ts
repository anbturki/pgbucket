import { STORAGE_OPERATION, STORAGE_POLICY_NAME } from "../constants";
import { AppError } from "../errors";
import { type PolicyRequest, policyDefinitionOf } from "./policy-templates";
import { isAdmin, type StoragePrincipal } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type { Bucket, StorageTablesOf } from "./storage-tables";

export interface PolicyUseCaseDeps {
  readonly tables: StorageTablesOf;
  readonly now: () => Date;
  readonly newId: () => string;
}

export interface PolicyPage {
  readonly after: string | null;
  readonly limit: number;
}

const HEX = 16;
const NOT_HEX = /[^0-9a-f]/g;
const RULE_ID = new RegExp(STORAGE_POLICY_NAME.idPattern);

/** Access rules are administration: only a secret key, the owner of `storage.objects`, makes, lists, drops or tests one; a signed-in user never does. Checked before a body is read. */
export function refuseUnlessAdmin(principal: StoragePrincipal): void {
  if (!isAdmin(principal)) {
    throw new AppError("api_key_kind_not_allowed");
  }
}

/** The bucket whatever its own rules say: the server's login reads it. */
export async function bucketForAdmin(
  tables: StorageTablesOf,
  tx: ScopedTransaction,
  name: string,
): Promise<Bucket> {
  const bucket = await tx.asService((raw) => tables(raw).buckets.find(name));
  if (bucket === null) throw new AppError("storage_bucket_not_found");
  return bucket;
}

/** Its creation time in milliseconds, then random hex: rules sort in the order they were made. */
function ruleIdOf(deps: PolicyUseCaseDeps): string {
  const time = deps.now().getTime().toString(HEX);
  const random = deps.newId().toLowerCase().replace(NOT_HEX, "");
  const timeHex = time.padStart(STORAGE_POLICY_NAME.idTimeHexLength, "0");
  const randomHex = random.slice(-STORAGE_POLICY_NAME.idRandomHexLength);
  return `${timeHex}${randomHex}`;
}

/** A cursor names a rule id; any other position is a cursor this list never sent. */
function refuseUnlessRulePosition(after: string | null): void {
  if (after !== null && !RULE_ID.test(after)) {
    throw new AppError("cursor_invalid");
  }
}

export function createPolicyUseCases(deps: PolicyUseCaseDeps) {
  return {
    list(call: StorageCall, bucketName: string, page: PolicyPage) {
      refuseUnlessAdmin(call.principal);
      refuseUnlessRulePosition(page.after);
      return scoped(call, STORAGE_OPERATION.policyList, async (tx) => {
        const bucket = await bucketForAdmin(deps.tables, tx, bucketName);
        const { policies } = deps.tables(tx);
        return {
          bucket,
          policies: await policies.list(bucket.id, page.after, page.limit),
        };
      });
    },

    async create(
      tx: ScopedTransaction,
      call: StorageCall,
      request: { readonly bucketName: string; readonly rule: PolicyRequest },
    ) {
      refuseUnlessAdmin(call.principal);
      const definition = policyDefinitionOf(request.rule);
      const bucket = await bucketForAdmin(deps.tables, tx, request.bucketName);
      const write = { ...definition, id: ruleIdOf(deps), bucketId: bucket.id };
      const policy = await deps.tables(tx).policies.create(write);
      return { bucket, policy };
    },

    async remove(
      tx: ScopedTransaction,
      call: StorageCall,
      target: { readonly bucketName: string; readonly id: string },
    ) {
      refuseUnlessAdmin(call.principal);
      const bucket = await bucketForAdmin(deps.tables, tx, target.bucketName);
      const isRuleId = RULE_ID.test(target.id);
      const deleted =
        isRuleId &&
        (await deps.tables(tx).policies.delete(bucket.id, target.id));
      if (!deleted) throw new AppError("storage_policy_not_found");
      return bucket;
    },
  };
}

export type PolicyUseCases = ReturnType<typeof createPolicyUseCases>;
