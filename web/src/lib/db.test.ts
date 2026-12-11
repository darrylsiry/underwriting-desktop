import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { withTransaction } from "./db.ts";

function fakePool(opts: { failRollback?: boolean } = {}) {
  const log: string[] = [];
  const client = {
    query: async (sql: string) => {
      log.push(sql);
      if (opts.failRollback && sql === "ROLLBACK") throw new Error("connection gone");
      return { rows: [] };
    },
    release: (destroy?: boolean) => { log.push(`release ${!!destroy}`); },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { pool: { connect: async () => client as any }, log };
}

test("work that returns is committed, and the connection goes back to the pool (CR-190)", async () => {
  const { pool, log } = fakePool();
  assert.equal(await withTransaction(pool, async (c) => { await c.query("UPDATE t"); return 7; }), 7);
  assert.deepEqual(log, ["BEGIN", "UPDATE t", "COMMIT", "release false"]);
});

test("work that throws is rolled back, and a ROLLBACK that fails can't replace the error that caused it (CR-190)", async () => {
  const { pool, log } = fakePool({ failRollback: true });
  await assert.rejects(withTransaction(pool, async () => { throw new Error("the real reason"); }), /^Error: the real reason$/);
  assert.deepEqual(log, ["BEGIN", "ROLLBACK", "release true"], "a connection in an unknown state is dropped, not reused");

  const ok = fakePool();
  await assert.rejects(withTransaction(ok.pool, async () => { throw new Error("no"); }), /no/);
  assert.deepEqual(ok.log, ["BEGIN", "ROLLBACK", "release false"]);
});

test("a lock wait that gave up reads as someone else's change, wherever the transaction was written (CR-190)", async () => {
  const { pool } = fakePool();
  const timeout = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
  await assert.rejects(withTransaction(pool, async () => { throw timeout; }), /^Error: Someone else is changing this file right now\. Try again in a moment\.$/);
});

test("every transaction in the app goes through withTransaction, so none of them can drift again (CR-190)", () => {
  const src = new URL("../", import.meta.url);
  // advisory-lock.ts holds a lock on a transaction that writes nothing and always rolls back: not a unit of work.
  const own = new Set(["lib/db.ts", "lib/advisory-lock.ts"]);
  const handWritten = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !own.has(f))
    .filter((f) => /\.query\(\s*"BEGIN"/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(handWritten, []);
});
