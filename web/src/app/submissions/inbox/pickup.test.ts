import assert from "node:assert/strict";
import { test } from "node:test";
import { AlreadyPickedUp } from "../../../lib/inbox-files.ts";
import type { Extraction } from "../../../lib/submission";
import { pickUp, type PickupDeps } from "./pickup.ts";

const FOLDER = "20261030-1432-suncoast-roofing-llc";

const extraction = (over: Record<string, unknown> = {}) => ({
  submission: { applicant: { name: "Suncoast Roofing LLC" }, loss_history: [] }, fields: {}, conflicts: [], missing_for_rating: [],
  documents: [], notes: [], warnings: [], claude: null, claude_error: null, unread_losses: [], ...over,
}) as unknown as Extraction;

/** The ingestion service's stream: a step, then `last`. */
const ndjson = (last: Record<string, unknown>) =>
  new Response([{ type: "step", stage: "receive", message: "Received 1 file(s)", t: 0.1 }, last].map((e) => JSON.stringify(e) + "\n").join(""));

/** Run the route's work with stubs; returns the events it sent and what was stored. */
async function run(over: Partial<PickupDeps> = {}) {
  const events: Record<string, unknown>[] = [];
  const stored: Extraction[] = [];
  const deps: PickupDeps = {
    waiting: async () => [{ folder: FOLDER }],
    files: () => [new File(["%PDF-1.4"], "app.pdf", { type: "application/pdf" })],
    extract: async () => ndjson({ type: "result", result: extraction(), t: 1 }),
    store: async (_files, ex) => { stored.push(ex); return { id: "id-1", reference: "SUB-0001" }; },
    service: "ingestion:8000",
    ...over,
  };
  const result = await pickUp(FOLDER, "underwriter1", (e) => events.push(e), deps);
  return { events, stored, result, last: events.at(-1)! };
}

test("a read that finished is stored and named", async () => {
  const { last, stored, result } = await run();
  assert.equal(stored.length, 1);
  assert.deepEqual(result, { id: "id-1", reference: "SUB-0001" });
  assert.equal(last.type, "stored");
});

test("a failed Claude read is an error the panel can retry, and nothing is stored (CR-212)", async () => {
  const { last, stored, result } = await run({
    extract: async () => ndjson({ type: "result", result: extraction({ claude_error: "Claude API error 529: Overloaded" }), t: 30 }),
  });
  assert.deepEqual(stored, [], "the folder stays in the inbox");
  assert.equal(result, null);
  assert.equal(last.type, "error");
  assert.ok(!last.final, "Try again shows");
  assert.equal(last.message, `Claude couldn't read the documents (Claude API error 529: Overloaded). Nothing was saved, and ${FOLDER} stays in the inbox; try again.`);
});

test("losing the race for a folder says so, offers no retry and doesn't blame the document reader (CR-229)", async () => {
  const { last } = await run({ store: async () => { throw new AlreadyPickedUp(FOLDER); } });
  assert.equal(last.type, "error");
  assert.equal(last.final, true);
  assert.equal(last.message, `${FOLDER} was already picked up from the inbox. Refresh the page.`);
});

test("a submission that was read but couldn't be saved says so and names no service (CR-229)", async () => {
  const { last } = await run({ store: async () => { throw new Error("connection terminated unexpectedly"); } });
  assert.equal(last.type, "error");
  assert.ok(!last.final, "a database blip can be retried");
  assert.equal(last.message, `The submission was read but couldn't be saved (connection terminated unexpectedly). Nothing was saved, and ${FOLDER} stays in the inbox; try again.`);
});

test("a folder that can't be sent is the folder's problem, not the document reader's (CR-229)", async () => {
  let sent = false;
  const { last } = await run({
    files: () => { throw new Error(`${FOLDER} is larger than 25 MB`); },
    extract: async () => { sent = true; return ndjson({ type: "result", result: extraction(), t: 1 }); },
  });
  assert.equal(sent, false);
  assert.equal(last.type, "error");
  assert.equal(last.final, true);
  assert.equal(last.message, `${FOLDER} is larger than 25 MB. Nothing was sent or saved.`);
});

test("the document reader's own failures still name it", async () => {
  const down = await run({ extract: async () => { throw new TypeError("fetch failed"); } });
  assert.match(String(down.last.message), /^The document reader isn't responding/);
  const early = await run({ extract: async () => new Response(JSON.stringify({ type: "step", stage: "receive", message: "x", t: 0 }) + "\n") });
  assert.match(String(early.last.message), /^The document reader stopped before it finished/);
});
