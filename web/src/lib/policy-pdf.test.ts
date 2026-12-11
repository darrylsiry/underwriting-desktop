import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PDFPage } from "pdf-lib";
import { operationsLine, renderBinderPdf, renderPolicyPdf, type PolicyDocument } from "./policy-pdf.ts";

const policy = (over: Partial<PolicyDocument> = {}): PolicyDocument => ({
  policyNumber: "GL-26-00001", binderNumber: "BND-26-00001", quoteNumber: "Q-2026-0001", quoteVersion: 1, boundAt: new Date("2026-03-01T15:00:00Z"), boundBy: "pat",
  insuredName: "Hill Country Carpentry LLC", insuredAddress: ["1 Main St", "Austin, TX 78701"], producer: ["Copper State Insurance Group"],
  effectiveDate: "2026-03-15", expirationDate: "2027-03-15", limits: [{ label: "Each occurrence", amount: 1_000_000 }], deductible: 2500,
  classCode: "91342", classDescription: "Carpentry", operations: "Finish carpentry. No framing or structural work.", states: ["TX"], grossReceipts: 1_000_000,
  premium: 9000, policyFee: 250, surplusLinesTax: 400, surplusLinesTaxRate: 0.0485, homeState: "TX", total: 9650, rateVersion: "2026.1",
  subjectivities: [{ text: "Signed and dated application", status: "received", due_date: null }], forms: ["CG 00 01"],
  ...over,
});

/** Every string a render draws, in order, joined: wrapped lines join back with the space they were split at. */
async function drawnText(t: TestContext, render: () => Promise<unknown>): Promise<string> {
  const drawn: string[] = [];
  const real = PDFPage.prototype.drawText;
  t.mock.method(PDFPage.prototype, "drawText", function (this: PDFPage, text: string, options?: Parameters<PDFPage["drawText"]>[1]) {
    drawn.push(text);
    return real.call(this, text, options);
  });
  await render();
  return drawn.join(" ");
}

test("a binder with no subjectivities says so, and doesn't call them all received (CR-248)", async (t) => {
  const none = await drawnText(t, () => renderBinderPdf(policy({ subjectivities: [] })));
  assert.match(none, /This binder has no subjectivities\./);
  assert.doesNotMatch(none, /have been received/);
});

test("a binder whose subjectivities all came in still says they have been received (CR-248)", async (t) => {
  const received = await drawnText(t, () => renderBinderPdf(policy()));
  assert.match(received, /All subjectivities have been received\./);
  assert.doesNotMatch(received, /no subjectivities/);
});

test("a policy bound with no subjectivities leaves that condition out (CR-248)", async (t) => {
  const none = await drawnText(t, () => renderPolicyPdf(policy({ subjectivities: [] })));
  assert.doesNotMatch(none, /bound subject to the subjectivities/);
  assert.match(none, /Cancellation/, "the other conditions are still there");
});

test("a policy bound with subjectivities keeps the condition naming its binder (CR-248)", async (t) => {
  const some = await drawnText(t, () => renderPolicyPdf(policy()));
  assert.match(some, /bound subject to the subjectivities on binder BND-26-00001/);
});

test("the classification schedule prints one full stop after the operations description (CR-234)", async (t) => {
  assert.equal(operationsLine("Finish carpentry.", ["TX"]), "Operations: Finish carpentry. States of operation: TX.");
  assert.equal(operationsLine("Finish carpentry", ["TX", "OK"]), "Operations: Finish carpentry. States of operation: TX, OK.");
  assert.equal(operationsLine("  Finish carpentry.  ", ["TX"]), "Operations: Finish carpentry. States of operation: TX.");
  assert.equal(operationsLine("Roofing, gutters etc...", ["TX"]), "Operations: Roofing, gutters etc... States of operation: TX.", "an ellipsis is the writer's");
  assert.equal(operationsLine("", ["TX"]), "States of operation: TX.");
  const text = await drawnText(t, () => renderPolicyPdf(policy()));
  assert.match(text, /No framing or structural work\. States of operation: TX\./);
  assert.doesNotMatch(text, /\.\. States/);
});
