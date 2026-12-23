import {
  STORAGE_POLICY_REFUSAL,
  STORAGE_POLICY_TEMPLATE,
  type StoragePolicyOperation,
  type StoragePolicyRole,
  type StoragePolicyTemplate,
  STORAGE_POLICY_TEMPLATE_SHAPES as TEMPLATES,
  type StoragePolicyTemplateShape as TemplateShape,
} from "../constants";
import { compiledConditionOf, refusePolicy } from "./policy-expressions";

/** A rule as a request asks for it. */
export interface PolicyRequest {
  readonly template: StoragePolicyTemplate;
  readonly operation: StoragePolicyOperation;
  /** Only with the `custom` template; `undefined`: the template's roles. */
  readonly roles: readonly StoragePolicyRole[] | undefined;
  /** Only with the `custom` template. */
  readonly expression: string | undefined;
}

/** A rule ready to make: the condition as the request wrote it, and as Postgres will read it. */
export interface PolicyDefinition {
  readonly template: StoragePolicyTemplate;
  readonly operation: StoragePolicyOperation;
  readonly roles: readonly StoragePolicyRole[];
  readonly expression: string;
  readonly condition: string;
}

/** A custom template takes the request's condition and needs one; any other brings its own and takes none. */
function expressionOf(shape: TemplateShape, request: PolicyRequest): string {
  const condition = shape.condition ?? request.expression;
  const isOneGiven =
    (shape.condition === null) !== (request.expression === undefined);
  if (condition === undefined || !isOneGiven) {
    refusePolicy(STORAGE_POLICY_REFUSAL.templateExpression);
  }
  return condition;
}

/** Only a custom rule names its roles: a template's roles are part of what it means, so `signed_in` never reaches `anon`. */
function rolesOf(
  shape: TemplateShape,
  request: PolicyRequest,
): StoragePolicyRole[] {
  if (request.roles === undefined) return [...shape.roles];
  if (request.template !== STORAGE_POLICY_TEMPLATE.custom) {
    refusePolicy(STORAGE_POLICY_REFUSAL.templateRoles);
  }
  return [...new Set(request.roles)].sort();
}

/** The rule a request asks for, every template's condition checked by the same rules as a custom one. */
export function policyDefinitionOf(request: PolicyRequest): PolicyDefinition {
  const shape = TEMPLATES[request.template];
  if (!shape.operations.includes(request.operation)) {
    refusePolicy(STORAGE_POLICY_REFUSAL.templateOperation);
  }
  const expression = expressionOf(shape, request);
  const roles = rolesOf(shape, request);
  return {
    template: request.template,
    operation: request.operation,
    roles,
    expression,
    condition: compiledConditionOf(expression),
  };
}
