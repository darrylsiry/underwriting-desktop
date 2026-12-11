import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityEvent } from "../activity-panel";
import { readActivity } from "./read-activity.ts";

const stream = (...events: object[]) => new Response(events.map((e) => JSON.stringify(e) + "\n").join("")).body!;

async function read(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const events: ActivityEvent[] = [];
  await readActivity(body, (e) => events.push(e), signal);
  return events;
}

const step = (t: number) => ({ type: "step", stage: "claude", message: "Claude is writing the extraction", t });

test("a stream that closes without a final event ends with an error the panel can retry (CR-260)", async () => {
  const events = await read(stream(step(1.5), step(12.25)));
  assert.equal(events.length, 3);
  const last = events.at(-1)!;
  assert.equal(last.type, "error");
  assert.equal(last.t, 12.25);
  assert.ok(!last.final, "Try again shows");
  assert.equal(last.message, "The connection closed before the extraction finished. Close this panel and check the inbox: if the folder is still listed, nothing was saved and you can extract it again.");
});

test("a stream that ends with stored or with an error adds nothing", async () => {
  const stored = await read(stream(step(1), { type: "stored", id: "x", reference: "SUB-0001", message: "Saved", t: 2 }));
  assert.deepEqual(stored.map((e) => e.type), ["step", "stored"]);
  const failed = await read(stream(step(1), { type: "error", message: "Nothing was saved; try again.", t: 2 }));
  assert.deepEqual(failed.map((e) => e.type), ["step", "error"]);
});

test("a panel the user closed isn't told the connection closed", async () => {
  const closed = new AbortController();
  closed.abort();
  assert.deepEqual((await read(stream(step(1)), closed.signal)).map((e) => e.type), ["step"]);
});

test("an event split across chunks is read whole", async () => {
  const line = JSON.stringify({ type: "stored", id: "x", reference: "SUB-0001", message: "Saved", t: 2 }) + "\n";
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(encoder.encode(line.slice(0, 10))); c.enqueue(encoder.encode(line.slice(10))); c.close(); },
  });
  assert.deepEqual((await read(body)).map((e) => e.type), ["stored"]);
});
