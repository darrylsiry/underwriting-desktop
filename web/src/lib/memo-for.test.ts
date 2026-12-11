import assert from "node:assert/strict";
import { test } from "node:test";
import { memoFor } from "./memo-for.ts";

test("one call per window, shared by those asking at once, including an empty answer (CR-085)", async () => {
  let clock = 1_000;
  let calls = 0;
  const get = memoFor(30_000, async () => { calls += 1; return null; }, { now: () => clock });

  assert.deepEqual(await Promise.all([get(), get(), get()]), [null, null, null]);
  assert.equal(calls, 1);

  clock += 29_999;
  await get();
  assert.equal(calls, 1);

  clock += 1;
  await get();
  assert.equal(calls, 2);
});

test("an answer `keep` refuses is shared by those asking at once, then asked again (CR-194)", async () => {
  let calls = 0;
  let answer = new Map<string, string>();
  const get = memoFor(300_000, async () => { calls += 1; return answer; }, { keep: (m) => m.size > 0, now: () => 0 });

  assert.deepEqual((await Promise.all([get(), get()])).map((m) => m.size), [0, 0]);
  assert.equal(calls, 1);

  answer = new Map([["91342", "Carpentry"]]);
  assert.equal((await get()).size, 1);
  assert.equal(calls, 2);
  await get();
  assert.equal(calls, 2);   // a kept answer is remembered for the window
});
