import { z } from "zod";
import type { CallerRoles } from "../application/caller-roles";
import type { DatabaseQuery } from "../application/database-pool";
import { STORAGE_POLICY_ROLES } from "../constants";

/** Each role that is gone, that the login may not switch to, or that lost its grants. */
const FAULTS = `select r.oid is null as "isGone",
    r.oid is not null and not pg_catalog.pg_has_role(session_user, r.oid, 'SET') as "isNotGranted",
    r.oid is null or not pg_catalog.has_schema_privilege(r.oid, 'storage', 'usage') as "isBare",
    pg_catalog.format('create role %1$I nologin noinherit;', w."name") as "create",
    pg_catalog.format('grant %1$I to %2$I with set true;', w."name", session_user) as "grant"
  from pg_catalog.unnest($1::pg_catalog.text[]) with ordinality as w("name", "at")
  left join pg_catalog.pg_roles r on r.rolname operator(pg_catalog.=) w."name"
  order by w."at"`;

const roleRow = z.object({
  isGone: z.boolean(),
  isNotGranted: z.boolean(),
  isBare: z.boolean(),
  create: z.string(),
  grant: z.string(),
});

export function createPostgresCallerRoles(db: DatabaseQuery): CallerRoles {
  async function roles() {
    const { rows } = await db.query(FAULTS, [[...STORAGE_POLICY_ROLES]]);
    return rows.map((row) => roleRow.parse(row));
  }
  return {
    async check() {
      const found = await roles();
      const run = found.flatMap((role) => {
        if (role.isGone) return [role.create, role.grant];
        return role.isNotGranted ? [role.grant] : [];
      });
      return { run, restoreAgain: found.some(({ isBare }) => isBare) };
    },
    async repair() {
      for (const { isNotGranted, grant } of await roles()) {
        if (!isNotGranted) continue;
        /** Refused without ADMIN on the role, or already done by a server starting beside this one: `check` tells which. */
        await db.query(grant, []).catch(() => {});
      }
    },
  };
}
