import type { ByteStore } from "../bytes/byte-store";
import { STORAGE_UPLOAD_SESSION_SWEEP } from "../constants";
import type { DatabaseQuery } from "./database-pool";
import type { StorageTablesOf } from "./storage-tables";
import { targetOf, type UploadSession } from "./upload-sessions";

export interface SessionSweepDeps {
  readonly tables: StorageTablesOf;
  readonly byteStore: Pick<ByteStore, "abortMultipart">;
  readonly now: () => Date;
}

/** `false` when the byte store did not answer: the row stays for a later pass. */
function aborted(deps: SessionSweepDeps, session: UploadSession) {
  return deps.byteStore.abortMultipart(targetOf(session)).then(
    () => true,
    () => false,
  );
}

/** One bounded pass over the sessions past their life: each aborted at the byte store, then its row dropped. Answers how many went. */
export async function sweepStaleSessions(
  deps: SessionSweepDeps,
  raw: DatabaseQuery,
): Promise<number> {
  const rows = deps.tables(raw).uploadSessions;
  const limit = STORAGE_UPLOAD_SESSION_SWEEP.sessionsPerPass;
  const stale = await rows.takeStale(deps.now(), limit);
  let dropped = 0;
  for (const session of stale) {
    if (!(await aborted(deps, session))) continue;
    await rows.delete(session.id);
    dropped += 1;
  }
  return dropped;
}
