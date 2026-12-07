import "server-only";
import type { RefreshCoordinator } from "./token-manager";

export type PgQueryable = {
  query(text: string, params?: unknown[]): Promise<unknown>;
  release(): void;
};
export type PgPoolLike = {
  connect(): Promise<PgQueryable>;
};

const LOCK_KEY_SQL =
  "select pg_advisory_xact_lock( hashtextextended('gcal_refresh:' || $1::text, 0) )";

export function createPgRefreshCoordinator(pool: PgPoolLike): RefreshCoordinator {
  return {
    async runExclusive<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(LOCK_KEY_SQL, [connectionId]);
        const result = await fn();
        await client.query("commit");
        return result;
      } catch (err) {
        try {
          await client.query("rollback");
        } catch {
          /* ignore rollback failure */
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
