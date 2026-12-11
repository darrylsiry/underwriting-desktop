import { Pool, type PoolClient } from "pg";

// The web app owns two databases: `customer` (insureds, submissions) and
// `policy` (quotes, binders, policies, audit events).
export type DbName = "customer" | "policy";

/** A pool or a checked-out client: anything `query` can run on, so a function can join a caller's transaction. */
export type Queryable = Pick<Pool, "query">;

const urls: Record<DbName, string> = {
  customer: process.env.CUSTOMER_DATABASE_URL ?? "postgresql://uw:uw@localhost:5432/customer",
  policy: process.env.POLICY_DATABASE_URL ?? "postgresql://uw:uw@localhost:5432/policy",
};

// Give up on a database that doesn't answer, so health checks, pages and sign-in can't hang (CR-026).
// query_timeout rather than statement_timeout: node-pg sends statement_timeout as a startup parameter,
// which a PgBouncer in front of the database refuses by default, and that would stop every connection.
const TIMEOUTS = { connectionTimeoutMillis: 5_000, query_timeout: 30_000 };

const globalPools = globalThis as unknown as { __pools?: Record<DbName, Pool> };

// An idle connection that drops is reported on its pool, and an emitter with no listener throws (CR-172).
function newPool(name: DbName): Pool {
  const pool = new Pool({ connectionString: urls[name], ...TIMEOUTS });
  pool.on("error", (err) => console.error(`[db] idle ${name} connection lost: ${err.message}`));
  return pool;
}

export const pools: Record<DbName, Pool> = (globalPools.__pools ??= { customer: newPool("customer"), policy: newPool("policy") });

export const customerDb = pools.customer;
export const policyDb = pools.policy;

/**
 * `fn` in one transaction on a connection of its own: COMMIT when it returns, ROLLBACK when it throws (CR-190).
 * A ROLLBACK that fails can't replace the error that caused it, and its connection is dropped rather than reused.
 * A lock wait that gave up (lock_not_available, from a `lock_timeout`; CR-220) reads as someone else's change.
 */
export async function withTransaction<T>(pool: { connect(): Promise<PoolClient> }, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => { broken = true; });
    if ((err as { code?: string }).code === "55P03") throw new Error("Someone else is changing this file right now. Try again in a moment.");
    throw err;
  } finally {
    client.release(broken);
  }
}
