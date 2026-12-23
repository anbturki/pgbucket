/** Statements on one connection: a pool's, or one transaction's. */
export interface DatabaseQuery {
  query(
    text: string,
    values: readonly unknown[],
  ): Promise<{ readonly rows: readonly unknown[] }>;
}

/** One connection kept out of its pool until it is given back, so what its session holds lasts across a request. */
export interface HeldConnection extends DatabaseQuery {
  /** Gives the connection back to its pool for the next holder. */
  release(): void;
  /** Closes the connection instead, so whatever its session still holds ends with it. */
  discard(): void;
}

export interface DatabasePool extends DatabaseQuery {
  /** Runs `work` in one transaction on one connection: committed when it resolves, rolled back when it throws. */
  transaction<T>(work: (tx: DatabaseQuery) => Promise<T>): Promise<T>;
  /** A connection of the small lock pool, never one the queries above wait for; refused once the lock wait passes with none free. */
  holdLockConnection(): Promise<HeldConnection>;
  /** Closes every connection once the queries it holds have settled. */
  end(): Promise<void>;
}
