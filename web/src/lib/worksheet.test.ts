import assert from "node:assert/strict";
import { test } from "node:test";
import { inputText } from "./renewal-compare.ts";
import { checkRateable, FieldError, formField, inputChanges, limitsValue, rateWarnings, inputUnit, INPUT_DEFS, parseInputs, parseSchedule, rateTermsOf, worksheetChips, worksheetFingerprint, type RatingInputs } from "./worksheet.ts";

const form = {
  class_code: "98677", gross_receipts: "$2,300,000", states: "TX, OK", home_state: "tx",
  occurrence_limit: "1,000,000", aggregate_limit: "$2,000,000", deductible: "2,500", residential_pct: "100%",
  subcontracted_pct: "0", subcontractor_coi_required: "yes", max_height_ft: "45", experience_mod: "1.00",
};

test("formatted money and percent inputs parse to numbers (UX-004)", () => {
  const inputs = parseInputs(form);
  assert.equal(inputs.gross_receipts, 2_300_000);
  assert.equal(inputs.deductible, 2500);
  assert.equal(inputs.residential_pct, 100);
  assert.equal(inputs.experience_mod, 1);
  assert.equal(inputs.home_state, "TX");
  assert.deepEqual(inputs.states, ["TX", "OK"]);
});

test("a bad input names its field (UX-001)", () => {
  assert.throws(() => parseInputs({ ...form, gross_receipts: "2,3o0,000" }), (err: unknown) =>
    err instanceof FieldError && err.field === "gross_receipts" && /"2,3o0,000" is not a number/.test(err.message));
  assert.throws(() => parseSchedule({ "schedule.safety.pct": "-5" }), (err: unknown) =>
    err instanceof FieldError && err.field === "schedule.safety.rationale");
  assert.throws(() => parseSchedule({ "schedule.safety.pct": "-15", "schedule.safety.rationale": "documented toolbox talks" }), (err: unknown) =>
    err instanceof FieldError && err.field === "schedule.safety.pct");
});

test("units follow the input kind", () => {
  const unit = (key: string) => inputUnit(INPUT_DEFS.find((d) => d.key === key)!);
  assert.equal(unit("gross_receipts"), "$");
  assert.equal(unit("residential_pct"), "%");
  assert.equal(unit("max_height_ft"), "ft");
  assert.equal(unit("experience_mod"), null);
});

test("inputChanges lists changed inputs and schedule categories (UX-003)", () => {
  const a: RatingInputs = parseInputs(form);
  const b: RatingInputs = { ...a, deductible: 1000 };
  const changes = inputChanges({ inputs: a, schedule: [] }, { inputs: b, schedule: [{ category: "safety", pct: -5, rationale: "x" }] });
  assert.deepEqual(changes.map((c) => [c.key, c.from, c.to]), [["deductible", 2500, 1000], ["schedule.safety", "0%", "-5%"]]);
  assert.deepEqual(inputChanges({ inputs: a, schedule: [] }, { inputs: a, schedule: [] }), []);
});

test("worksheetChips: the commercial chip persists while the worksheet chip tracks the rating", () => {
  const base = { hasRating: true, rated: true, ready: true, openReferrals: 0 };
  assert.deepEqual(worksheetChips({ ...base, hasRating: false, rated: false, ready: false }), { commercial: null, worksheet: { label: "Not rated", tone: "quiet" } });
  assert.deepEqual(worksheetChips({ ...base, rated: false, ready: false, quote: { number: "Q-2026-0001", version: 1 } }),
    { commercial: { label: "Quoted · Q-2026-0001 v1", tone: "action" }, worksheet: { label: "Rating out of date", tone: "attention" } });
  assert.deepEqual(worksheetChips({ ...base, ready: false, openReferrals: 2 }).worksheet, { label: "2 referrals open", tone: "attention", href: "#referrals" });
  assert.deepEqual(worksheetChips(base).worksheet, { label: "Ready to quote", tone: "done" });
  assert.equal(worksheetChips({ ...base, quote: { number: "Q", version: 1 }, quoteCurrent: true }).worksheet, null);
  assert.deepEqual(worksheetChips({ ...base, quote: { number: "Q", version: 1 }, quoteCurrent: false }).worksheet, { label: "Differs from quote", tone: "attention" });
  assert.deepEqual(worksheetChips({ ...base, policyNumber: "GL-26-00001", quote: { number: "Q", version: 1 } }), { commercial: { label: "Bound · GL-26-00001", tone: "done" }, worksheet: null });
});

test("gross receipts of zero is refused under the field, not by the rating service (CR-130)", () => {
  for (const gross_receipts of ["0", "$0", "0.4"]) {
    assert.throws(() => parseInputs({ ...form, gross_receipts }), (err: unknown) =>
      err instanceof FieldError && err.field === "gross_receipts" && err.message === "Gross receipts must be more than zero");
  }
  assert.equal(parseInputs({ ...form, deductible: "0", max_height_ft: "0" }).deductible, 0);   // zero is fine elsewhere
});

test("an experience mod holds two decimals, so what's shown is what's rated (CR-104)", () => {
  assert.equal(parseInputs({ ...form, experience_mod: "0.95" }).experience_mod, 0.95);
  assert.equal(parseInputs({ ...form, experience_mod: "1.1" }).experience_mod, 1.1);
  assert.equal(parseInputs({ ...form, experience_mod: ".9" }).experience_mod, 0.9);
  assert.throws(() => parseInputs({ ...form, experience_mod: "0.875" }), (err: unknown) =>
    err instanceof FieldError && err.field === "experience_mod" && /up to two decimals/.test(err.message));
  // What the input shows goes back in unchanged: a save with nothing touched isn't a change.
  for (const v of [1, 0.95, 1.1]) assert.equal(parseInputs({ ...form, experience_mod: inputText("experience_mod", v) }).experience_mod, v);
  // A longer value saved before the rule shows in full, not rounded to something a save would then write.
  assert.equal(inputText("experience_mod", 0.875), "0.875");
});

test("the worksheet fingerprint survives jsonb and notices any edit, reasons included (CR-017)", () => {
  const inputs = parseInputs(form);
  const schedule = [{ category: "safety", pct: -5, rationale: "Written program" }];
  const fingerprint = worksheetFingerprint(inputs, schedule);
  const shuffled = Object.fromEntries(Object.entries(inputs).reverse()) as RatingInputs;
  assert.equal(worksheetFingerprint(shuffled, [{ pct: -5, rationale: "Written program", category: "safety" }]), fingerprint);
  assert.notEqual(worksheetFingerprint({ ...inputs, deductible: 1 }, schedule), fingerprint);
  assert.notEqual(worksheetFingerprint(inputs, [{ ...schedule[0], rationale: "Different reason" }]), fingerprint);
  assert.notEqual(worksheetFingerprint(inputs, []), fingerprint);
});

test("gross receipts past the rating service's cap land under the field (CR-150)", () => {
  assert.throws(() => parseInputs({ ...form, gross_receipts: "1e31" }), (err: unknown) =>
    err instanceof FieldError && err.field === "gross_receipts" && /\$10,000,000,000 or less/.test(err.message));
  assert.equal(parseInputs({ ...form, gross_receipts: "$10,000,000,000" }).gross_receipts, 10_000_000_000);
});

// The shape of GET /rate-versions/{id}, cut down to the seeded 2026.1 rows these tests use.
const RATES = rateTermsOf({
  label: "2026.1",
  classes: [{ class_code: "98677" }, { class_code: "92215" }],
  factors: [
    { factor: "territory", key: "TX" }, { factor: "territory", key: "OK" }, { factor: "territory", key: "FL" },
    { factor: "ilf", key: "500000/1000000" }, { factor: "ilf", key: "1000000/2000000" }, { factor: "ilf", key: "1000000/3000000" },
    { factor: "deductible", key: "0" },
  ],
  parameters: [
    { name: "schedule_mod_min", value: 0.75 }, { name: "schedule_mod_max", value: 1.25 },
    { name: "experience_mod_min", value: 0.8 }, { name: "experience_mod_max", value: 1.5 },
    { name: "policy_fee", value: 250 }, { name: "sl_tax.TX", value: 0.0489 }, { name: "sl_tax.FL", value: 0.05 },
  ],
});

/** The FieldError checkRateable throws for `over`, as [field, message]; null when the rates carry it. */
function refusal(over: Partial<Record<string, string>>, schedule: Record<string, string> = {}): [string, string] | null {
  try {
    checkRateable(parseInputs({ ...form, ...over }), parseSchedule(schedule), RATES);
    return null;
  } catch (err) {
    if (!(err instanceof FieldError)) throw err;
    return [err.field, err.message];
  }
}

test("what the active rates can't rate is refused under its field, in the app's words (CR-242)", () => {
  assert.equal(refusal({}), null);
  assert.deepEqual(refusal({ states: "TX, CA, OR" }), ["states", "States of operation: rates 2026.1 don't cover CA or OR. They cover FL, OK and TX."]);
  assert.deepEqual(refusal({ home_state: "ok" }), ["home_state", "Home state (SL tax): rates 2026.1 have no surplus lines tax rate for OK. They have one for FL and TX."]);
  assert.deepEqual(refusal({ class_code: "91580" }), ["class_code", "Class code 91580 isn't on rates 2026.1. Pick a class from the list."]);
  assert.deepEqual(refusal({ occurrence_limit: "750,000" }), ["occurrence_limit", "Each occurrence: rates 2026.1 carry $500,000 or $1,000,000."]);
  assert.deepEqual(refusal({ aggregate_limit: "1,000,000" }),
    ["aggregate_limit", "General aggregate: with $1,000,000 each occurrence, rates 2026.1 carry $2,000,000 or $3,000,000."]);
  assert.equal(refusal({ occurrence_limit: "500,000", aggregate_limit: "1,000,000" }), null);
});

test("an experience mod or schedule total beyond the rates' range is refused under its field (CR-236)", () => {
  assert.deepEqual(refusal({ experience_mod: "0.50" }), ["experience_mod", "Experience mod: rates 2026.1 allow 0.80 to 1.50."]);
  assert.equal(refusal({ experience_mod: "1.50" }), null);
  const credits = (pct: string) => Object.fromEntries(["management", "safety", "subcontractor_controls"].flatMap((k) => [
    [`schedule.${k}.pct`, pct], [`schedule.${k}.rationale`, "documented and verified on site"]]));
  assert.deepEqual(refusal({}, credits("-10")), ["schedule.subcontractor_controls.pct", "Schedule total -30%: rates 2026.1 allow -25% to +25%. Reduce a credit."]);
  assert.deepEqual(refusal({}, credits("9")), ["schedule.subcontractor_controls.pct", "Schedule total +27%: rates 2026.1 allow -25% to +25%. Reduce a debit."]);
  assert.equal(refusal({}, credits("-8")), null);
});

test("a table the rate version doesn't carry isn't checked: the rating decides, as before (CR-242)", () => {
  const bare = rateTermsOf({ label: "x", classes: [], factors: [], parameters: [] });
  assert.doesNotThrow(() => checkRateable(parseInputs({ ...form, states: "CA", experience_mod: "0.10" }), [], bare));
});

test("the workbench's one limits select carries both limits, and a refusal of either shows under it (CR-242)", () => {
  const base = parseInputs(form);
  const pair = { ...form, limits: limitsValue(2_000_000, 4_000_000), occurrence_limit: "", aggregate_limit: "" };
  const picked = parseInputs(pair);
  assert.deepEqual([picked.occurrence_limit, picked.aggregate_limit], [2_000_000, 4_000_000]);
  assert.deepEqual({ ...picked, occurrence_limit: base.occurrence_limit, aggregate_limit: base.aggregate_limit }, base, "nothing else moves");
  assert.equal(formField("aggregate_limit", pair), "limits");
  assert.equal(formField("occurrence_limit", pair), "limits");
  assert.equal(formField("aggregate_limit", form), "aggregate_limit", "the two inputs, when the rates couldn't be read");
  assert.equal(formField("states", pair), "states");
});

test("intake warns, by field, of a state or limit pair the active rates can't rate (CR-242)", () => {
  const data = (applicant: object, operations: object, policy: object) =>
    ({ applicant, producer: {}, policy, operations, prior: {}, loss_history: [] }) as unknown as Parameters<typeof rateWarnings>[0];
  assert.deepEqual(rateWarnings(data({ state: "TX" }, { states: ["TX", "OK"] }, { occurrence_limit: 1_000_000, aggregate_limit: 2_000_000 }), RATES), {});
  assert.deepEqual(rateWarnings(data({ state: "OK" }, { states: ["TX", "CA", "NV"] }, { occurrence_limit: 1_000_000, aggregate_limit: 1_000_000 }), RATES), {
    "operations.states": "Rates 2026.1 don't cover CA or NV",
    "applicant.state": "Rates 2026.1 have no surplus lines tax rate for OK",
    "policy.aggregate_limit": "With $1,000,000 each occurrence, rates 2026.1 carry $2,000,000 or $3,000,000",
  });
  assert.deepEqual(rateWarnings(data({}, {}, { occurrence_limit: 2_000_000, aggregate_limit: 4_000_000 }), RATES), {
    "policy.occurrence_limit": "Rates 2026.1 carry $500,000 or $1,000,000 each occurrence",
  });
  assert.deepEqual(rateWarnings(data({}, {}, { occurrence_limit: 2_000_000 }), RATES), {}, "half a pair isn't a pair yet: Required for rating says so");
  assert.deepEqual(rateWarnings(data({ state: "OK" }, { states: ["CA"] }, {}), rateTermsOf({ label: "x", classes: [], factors: [], parameters: [] })), {},
    "a table the version doesn't carry isn't checked");
});
