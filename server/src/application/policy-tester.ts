// The probe (a write run as the caller in a transaction that always rolls back) follows
// supabase/storage's testPermission (src/storage/database/pg.ts, commit be3cecb4), Apache
// License 2.0; changed: see NOTICE.
import {
  KEY_KIND,
  STORAGE_OPERATION,
  STORAGE_POLICY_OPERATION,
  STORAGE_POLICY_REFUSAL,
  STORAGE_POLICY_ROLE,
  type StorageOperation,
  type StoragePolicyClaim,
  type StoragePolicyOperation,
  type StoragePolicyRole,
} from "../constants";
import { AppError } from "../errors";
import { refuseInvalidObjectName } from "./object-rules";
import { refusePolicy } from "./policy-expressions";
import { bucketForAdmin, refuseUnlessAdmin } from "./policy-use-cases";
import { principalOf, type StoragePrincipal } from "./principal";
import type { ScopedTransaction } from "./request-scope";
import { type StorageCall, scoped } from "./storage-call";
import type {
  Bucket,
  ObjectWrite,
  StorageTables,
  StorageTablesOf,
} from "./storage-tables";

export interface PolicyTesterDeps {
  readonly tables: StorageTablesOf;
  readonly newByteKey: () => string;
}

/** Who to test as, doing what, on which file. */
export interface PolicyTestRequest {
  readonly bucketName: string;
  readonly objectName: string;
  readonly operation: StoragePolicyOperation;
  readonly role: StoragePolicyRole;
  /** The user's id with `authenticated`; `null` with `anon`. */
  readonly userId: string | null;
  /** Claims the user's token would carry beside `sub`. */
  readonly claims: Readonly<Partial<Record<StoragePolicyClaim, unknown>>>;
}

/** The operation a file route names for the policy operation (`storage.object.delete` before any route runs it), so `storage.operation()` reads the same in a test. */
const ROUTE_OPERATION_OF: Readonly<
  Record<StoragePolicyOperation, StorageOperation>
> = {
  [STORAGE_POLICY_OPERATION.select]: STORAGE_OPERATION.objectGetAuthenticated,
  [STORAGE_POLICY_OPERATION.insert]: STORAGE_OPERATION.objectUpload,
  [STORAGE_POLICY_OPERATION.update]: STORAGE_OPERATION.objectUploadUpdate,
  [STORAGE_POLICY_OPERATION.delete]: STORAGE_OPERATION.objectDelete,
};

/** What a file a test made up is stored as (RFC 9110 section 8.3); nothing points at real bytes. */
const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

/** Ends the test's transaction in a rollback, carrying its answer out. */
class TestAnswered extends Error {
  readonly allowed: boolean;

  constructor(allowed: boolean) {
    super("policy test answered");
    this.allowed = allowed;
  }
}

/** The caller the test runs as: a publishable key, alone or with the user; never the admin's own key. */
function principalOfTest(
  admin: StoragePrincipal,
  request: PolicyTestRequest,
): StoragePrincipal {
  const isAuthenticated = request.role === STORAGE_POLICY_ROLE.authenticated;
  const hasUser = request.userId !== null;
  if (isAuthenticated !== hasUser) {
    refusePolicy(STORAGE_POLICY_REFUSAL.roleUserMismatch);
  }
  const caller = { ...admin.caller, keyKind: KEY_KIND.publishable };
  if (request.userId === null) return principalOf(caller, null);
  const claims = { ...request.claims, sub: request.userId };
  return principalOf(caller, { subject: request.userId, claims });
}

/** `false` for the refusal row level security answers; any other failure is the test's. */
async function admitted(attempt: Promise<unknown>): Promise<boolean> {
  try {
    await attempt;
    return true;
  } catch (error) {
    const isDenied =
      error instanceof AppError && error.code === "storage_access_denied";
    if (isDenied) return false;
    throw error;
  }
}

/** The files table's statement for the operation, as the caller, under every rule of the bucket: a read or a delete no rule admits finds no row, a write no rule admits is refused. */
async function attemptOf(
  tables: StorageTables,
  operation: StoragePolicyOperation,
  write: ObjectWrite,
): Promise<boolean> {
  const { objects } = tables;
  if (operation === STORAGE_POLICY_OPERATION.select) {
    return (await objects.find(write.bucketId, write.name)) !== null;
  }
  if (operation === STORAGE_POLICY_OPERATION.insert) {
    return admitted(objects.insert(write));
  }
  if (operation === STORAGE_POLICY_OPERATION.update) {
    return admitted(objects.upsert(write));
  }
  const deleted = await objects.deleteNamed(write.bucketId, [write.name]);
  return deleted.length > 0;
}

/** The file as the test needs it: gone for an upload, there for anything else (the real row when one exists). */
async function setUp(
  deps: PolicyTesterDeps,
  tx: ScopedTransaction,
  operation: StoragePolicyOperation,
  write: ObjectWrite,
) {
  await tx.asService(async (raw) => {
    const { objects } = deps.tables(raw);
    const existing = await objects.find(write.bucketId, write.name);
    if (operation === STORAGE_POLICY_OPERATION.insert) {
      if (existing !== null) {
        await objects.deleteNamed(write.bucketId, [write.name]);
      }
      return;
    }
    if (existing === null) await objects.insert(write);
  });
}

function writeOf(
  deps: PolicyTesterDeps,
  bucket: Bucket,
  request: PolicyTestRequest,
): ObjectWrite {
  return {
    bucketId: bucket.id,
    name: request.objectName,
    ownerId: request.userId,
    byteKey: deps.newByteKey(),
    size: 0,
    mimeType: UNKNOWN_MEDIA_TYPE,
    sha256: null,
    etag: null,
    cacheControl: null,
    userMetadata: null,
  };
}

/**
 * The policy tester: the bucket's rules judged as a chosen user (or a
 * publishable key alone) for one operation on one file name, by running the
 * files table's statement for it as that caller in a transaction that always rolls
 * back. It answers allowed or not, never a file's data, and changes nothing.
 */
export function createPolicyTester(deps: PolicyTesterDeps) {
  return async function test(
    call: StorageCall,
    request: PolicyTestRequest,
  ): Promise<boolean> {
    refuseUnlessAdmin(call.principal);
    refuseInvalidObjectName(request.objectName);
    const tested = {
      ...call,
      principal: principalOfTest(call.principal, request),
    };
    const operation = ROUTE_OPERATION_OF[request.operation];
    try {
      await scoped(tested, operation, async (tx) => {
        const bucket = await bucketForAdmin(
          deps.tables,
          tx,
          request.bucketName,
        );
        const write = writeOf(deps, bucket, request);
        await setUp(deps, tx, request.operation, write);
        const allowed = await attemptOf(
          deps.tables(tx),
          request.operation,
          write,
        );
        throw new TestAnswered(allowed);
      });
    } catch (error) {
      if (error instanceof TestAnswered) return error.allowed;
      throw error;
    }
    throw new AppError("internal");
  };
}

export type PolicyTester = ReturnType<typeof createPolicyTester>;
