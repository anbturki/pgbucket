import { z } from "zod";
import type { PolicyRequest } from "../application/policy-templates";
import type { PolicyTestRequest } from "../application/policy-tester";
import {
  STORAGE_API_LIMITS,
  STORAGE_POLICY_CLAIM,
  STORAGE_POLICY_CLAIMS,
  STORAGE_POLICY_OPERATIONS,
  STORAGE_POLICY_ROLES,
  STORAGE_POLICY_TEMPLATES,
} from "../constants";

/** A user id as a token's `sub` may carry it; a policy reads it, never a lookup. */
const USER_ID_MAX_LENGTH = 255;

const operation = z.enum(STORAGE_POLICY_OPERATIONS);
const role = z.enum(STORAGE_POLICY_ROLES);

/** The claims a user's token passes on, `sub` aside: `user_id` names it. Their values stay open. */
const claimName = z
  .enum(STORAGE_POLICY_CLAIMS)
  .exclude([STORAGE_POLICY_CLAIM.sub]);
const claims = z.partialRecord(claimName, z.unknown());

/** The condition's length and words are judged by `compiledConditionOf`, so a refusal names its reason. */
export const PolicyModel = {
  create: z.strictObject({
    template: z.enum(STORAGE_POLICY_TEMPLATES),
    operation,
    roles: z.array(role).min(1).max(STORAGE_POLICY_ROLES.length).optional(),
    expression: z.string().min(1).optional(),
  }),
  test: z.strictObject({
    operation,
    path: z.string().min(1).max(STORAGE_API_LIMITS.objectNameMaxBytes),
    role,
    user_id: z.string().min(1).max(USER_ID_MAX_LENGTH).optional(),
    claims: claims.optional(),
  }),
} as const;

export function policyRequestOf(
  body: z.infer<typeof PolicyModel.create>,
): PolicyRequest {
  return {
    template: body.template,
    operation: body.operation,
    roles: body.roles,
    expression: body.expression,
  };
}

export function policyTestOf(
  bucketName: string,
  body: z.infer<typeof PolicyModel.test>,
): PolicyTestRequest {
  return {
    bucketName,
    objectName: body.path,
    operation: body.operation,
    role: body.role,
    userId: body.user_id ?? null,
    claims: body.claims ?? {},
  };
}
