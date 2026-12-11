import assert from "node:assert/strict";
import { test } from "node:test";
import { bindBlockers, bindConfirmText, policyNumbers, subjectivityStatus } from "./bind-rules.ts";

const quote = { status: "issued", valid_until: "2026-11-22", effective_date: "2026-11-01", expiration_date: "2027-11-01" };

test("an issued, unexpired quote can be bound", () => {
  assert.deepEqual(bindBlockers(quote, "2026-10-23"), []);
});

test("superseded, bound and expired quotes can't", () => {
  assert.match(bindBlockers({ ...quote, status: "superseded" }, "2026-10-23")[0], /newer version/);
  assert.match(bindBlockers({ ...quote, status: "bound" }, "2026-10-23")[0], /already bound/);
  assert.match(bindBlockers(quote, "2026-11-23")[0], /expired on Nov 22, 2026/);
});

test("unreceived subjectivities stay open, due in 30 days", () => {
  assert.deepEqual(subjectivityStatus(["Signed app", "Loss runs"], new Set([0]), "2026-10-23"), [
    { text: "Signed app", status: "received", due_date: null },
    { text: "Loss runs", status: "open", due_date: "2026-11-22" },
  ]);
});

test("policy and binder numbers share the sequence", () => {
  assert.deepEqual(policyNumbers(7, 2026), { policy: "GL-26-00007", binder: "BND-26-00007" });
});

test("the Bind confirmation says a quote has no subjectivities, rather than that they are all received (CR-248)", () => {
  assert.equal(bindConfirmText("Bind Q-2026-0001 v1 for $1,155", 0, 0),
    "Bind Q-2026-0001 v1 for $1,155?\nThis quote has no subjectivities.\nThis issues policy and binder numbers and books the premium to the GL.");
  assert.match(bindConfirmText("Bind", 2, 0), /\nAll subjectivities received\.\n/);
  assert.match(bindConfirmText("Bind", 2, 1), /\n1 subjectivity stays open, due in 30 days\.\n/);
  assert.match(bindConfirmText("Bind", 3, 2), /\n2 subjectivities stay open, due in 30 days\.\n/);
});
