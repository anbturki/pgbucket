/** What keeps users' calls from working: nothing when `run` is empty and `restoreAgain` is `false`. */
export interface CallerRolesFault {
  /** The statements an administrator has to run on the database. */
  readonly run: readonly string[];
  /** The roles have no grants here: a restore without them drops those, and every access rule. */
  readonly restoreAgain: boolean;
}

/** The database roles users' calls run as, which the server's login must be able to switch to. A restore into another cluster keeps the tables and loses that. */
export interface CallerRoles {
  check(): Promise<CallerRolesFault>;
  /** Grants the roles to the server's login where it may do so itself. */
  repair(): Promise<void>;
}
