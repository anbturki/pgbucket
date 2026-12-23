import { AppError } from "../errors";
import type { ScopedTransaction } from "./request-scope";
import type { Bucket, StorageTablesOf } from "./storage-tables";

/** The bucket as the server reads it, out of row level security: its limits bind whoever writes into it. */
export async function bucketAsServer(
  tables: StorageTablesOf,
  tx: ScopedTransaction,
  name: string,
): Promise<Bucket> {
  const bucket = await tx.asService((raw) => tables(raw).buckets.find(name));
  if (bucket === null) throw new AppError("storage_bucket_not_found");
  return bucket;
}
