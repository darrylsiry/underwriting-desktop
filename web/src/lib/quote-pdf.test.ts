import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PDFPage } from "pdf-lib";
import { renderQuotePdf, type QuoteDocument } from "./quote-pdf.ts";
import { nextStepsText } from "./renewal-memo-pdf.ts";

const quote = (over: Partial<QuoteDocument> = {}): QuoteDocument => ({
  quoteNumber: "Q-2026-0001", version: 1, issuedAt: new Date("2026-11-23T15:00:00Z"), validUntil: "2026-12-23", issuedBy: "pat",
  insuredName: "Hill Country Carpentry LLC", insuredAddress: ["1 Main St", "Austin, TX 78701"], producer: ["Copper State Insurance Group"],
  effectiveDate: "2027-01-01", expirationDate: "2028-01-01", limits: [{ label: "Each occurrence", amount: 1_000_000 }, { label: "General aggregate", amount: 2_000_000 }],
  deductible: 2500, classCode: "91342", classDescription: "Carpentry", operations: "Finish carpentry.", states: ["TX"], grossReceipts: 1_000_000,
  premium: 9000, policyFee: 250, surplusLinesTax: 400, surplusLinesTaxRate: 0.0485, homeState: "TX", total: 9650, rateVersion: "2026.1",
  subjectivities: ["Signed and dated application"], forms: ["CG 00 01"],
  ...over,
});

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

test("a quote issued with no subjectivities says None under the heading, not nothing (CR-248)", async (t) => {
  const none = await drawnText(t, () => renderQuotePdf(quote({ subjectivities: [] })));
  assert.match(none, /SUBJECTIVITIES \(DUE WITHIN 30 DAYS OF BINDING UNLESS RECEIVED FIRST\) None\. FORMS AND ENDORSEMENTS/);
  const some = await drawnText(t, () => renderQuotePdf(quote()));
  assert.match(some, /UNLESS RECEIVED FIRST\) 1\.\s+Signed and dated application FORMS/);
});

test("the renewal memo and its quote give the insured the same last day to accept (CR-247)", async (t) => {
  const memo = nextStepsText({ quoteNumber: "Q-2026-0001", validUntil: "2026-12-23", subjectivities: [] });
  assert.match(memo, /confirm acceptance with your producer by 12\/23\/2026\.$/);
  assert.doesNotMatch(memo, /before/);
  assert.match(nextStepsText({ quoteNumber: "Q-2026-0001", validUntil: "2026-12-23", subjectivities: ["Signed renewal application"] }), /by 12\/23\/2026 and provide the following:$/);
  const q = await drawnText(t, () => renderQuotePdf(quote()));
  assert.match(q, /by 12\/23\/2026/, "the quote, which the bind rule agrees with");
});
