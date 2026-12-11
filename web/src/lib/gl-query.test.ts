import assert from "node:assert/strict";
import { test } from "node:test";
import { ledgerFileQuery, nothingToPushPath, parseLedgerQuery, pushFormFields, pushedAccountingPath, refusedPushPath } from "./gl-query.ts";

// UX-022, CR-127: after a push the page keeps the filter, so the download holds the lines the banner and audit row count.
test("a push that stamped lines names its batch and keeps the filter the file reads back", () => {
  assert.equal(pushedAccountingPath({ period: "this_month", from: "", to: "", type: "", batch: "" }, "GLX-20261031-001", 12, "xlsx"),
    "/accounting?period=this_month&pushed_batch=GLX-20261031-001&pushed=12&format=xlsx");
});

test("a partial push downloads every line it reports, not only the newly stamped ones (CR-127)", () => {
  const path = pushedAccountingPath({ period: "all", batch: "" }, "GLX-20261031-002", 3, "csv");
  const p = Object.fromEntries(new URL(path, "https://x.test").searchParams);
  assert.equal(p.batch, undefined);
  assert.equal(p.pushed_batch, "GLX-20261031-002");
  const { query } = parseLedgerQuery(p, "2026-10-31", "this_month");
  assert.equal(ledgerFileQuery(query, "csv"), "period=all&format=csv");
});

test("a push that stamped nothing keeps the filter it came from", () => {
  assert.equal(pushedAccountingPath({ period: "custom", from: "2026-10-01", to: "2026-10-31", type: "renewal", batch: "GLX-20261030-002" }, "GLX-20261031-003", 0, "csv"),
    "/accounting?period=custom&from=2026-10-01&to=2026-10-31&type=renewal&batch=GLX-20261030-002&pushed=0&format=csv");
});

test("a push with a bad filter is reported, and the bad values don't travel back (CR-139)", () => {
  for (const form of [{ period: "junk" }, { period: "custom", from: "2026-02-31" }]) {
    const { errors } = parseLedgerQuery(form, "2026-11-02", "all");
    assert.notEqual(errors.length, 0);
    const url = new URL(refusedPushPath(form, errors), "https://x.test");
    assert.match(url.searchParams.get("error") ?? "", /^Nothing was pushed: /);
    assert.equal(url.searchParams.get("period"), null);
  }
});

test("a push with nothing to send returns to the same filter with a message (CR-119)", () => {
  const url = new URL(nothingToPushPath({ period: "custom", from: "2020-01-01", to: "2020-01-31", type: "", batch: "" }), "https://x.test");
  assert.equal(url.searchParams.get("from"), "2020-01-01");
  assert.match(url.searchParams.get("msg") ?? "", /Nothing to push/);
  assert.equal(url.searchParams.get("pushed"), null);
});

test("the file link keeps what the push was filtered by (CR-114)", () => {
  const f = { from: null, to: null, type: "" as const, batch: "" };
  assert.equal(ledgerFileQuery(f, "json"), "period=all&format=json");
  assert.equal(ledgerFileQuery({ ...f, batch: "GLX-20261030-004" }, "csv"), "period=all&batch=GLX-20261030-004&format=csv");
  assert.equal(ledgerFileQuery({ ...f, from: "2026-03-01", to: "2026-03-31", type: "renewal" }, "xlsx"), "from=2026-03-01&to=2026-03-31&type=renewal&format=xlsx");
  assert.equal(ledgerFileQuery(f, "json", { download: true }), "period=all&format=json&download=1");
  // Read back through the API's own parser, the link lands on the same range.
  const { query } = parseLedgerQuery(Object.fromEntries(new URLSearchParams(ledgerFileQuery(f, "json"))), "2026-11-02", "this_month");
  assert.equal(query.period, "all");
  assert.equal(query.from, null);
});

test("inherited names are not transaction types (CR-107)", () => {
  for (const type of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const { query, errors } = parseLedgerQuery({ type }, "2026-11-02");
    assert.equal(query.type, "", type);
    assert.match(errors.join(), /type must be one of/, type);
  }
  assert.equal(parseLedgerQuery({ type: "renewal" }, "2026-11-02").query.type, "renewal");
});

test("a date that isn't on the calendar is an error, not a 500 at the Postgres cast (CR-068)", () => {
  const { query, errors } = parseLedgerQuery({ from: "2026-02-30" }, "2026-11-02");
  assert.match(errors.join(), /from must be a date/);
  // The bad date never reaches the query; with no usable date left, the page falls back to this month, not every line (CR-244).
  assert.deepEqual([query.period, query.from, query.to], ["this_month", "2026-11-01", "2026-11-30"]);
});

test("bare from and to mean a custom range, which is what the summary's month links send (CR-086)", () => {
  const { query } = parseLedgerQuery({ from: "2026-03-01", to: "2026-03-31" }, "2026-11-02", "this_month");
  assert.equal(query.period, "custom");
  assert.equal(query.from, "2026-03-01");
  assert.equal(query.to, "2026-03-31");
});

test("from and to with a preset other than custom are refused, not silently dropped (CR-199)", () => {
  const { query, errors } = parseLedgerQuery({ period: "this_month", from: "2026-01-01" }, "2026-11-22");
  assert.deepEqual(errors, ["from and to only go with period custom; this_month sets its own dates"]);
  assert.deepEqual([query.period, query.from, query.to], ["this_month", "2026-11-01", "2026-11-30"], "the page falls back to the preset");
  assert.equal(parseLedgerQuery({ period: "all", to: "2026-01-31" }, "2026-11-22").errors.length, 1);
  assert.deepEqual(parseLedgerQuery({ period: "this_month", from: "", to: "" }, "2026-11-22").errors, [], "empty date boxes are no dates");
  assert.deepEqual(parseLedgerQuery({ period: "custom", from: "2026-01-01", to: "2026-01-31" }, "2026-11-22").errors, []);
  assert.equal(parseLedgerQuery({ period: "yesterday", from: "2026-01-01" }, "2026-11-22").errors.length, 1, "a bad period is one error, not two");
});

test("a custom period with no dates is refused, not read as every line ever booked (CR-244)", () => {
  const empty = parseLedgerQuery({ period: "custom" }, "2026-11-22");
  assert.deepEqual(empty.errors, ["a custom period needs from, to or both"]);
  assert.deepEqual([empty.query.period, empty.query.from, empty.query.to], ["this_month", "2026-11-01", "2026-11-30"], "the page falls back to the default");
  assert.deepEqual(parseLedgerQuery({ period: "custom", from: "", to: "" }, "2026-11-22", "all").errors, ["a custom period needs from, to or both"]);
  assert.deepEqual(parseLedgerQuery({ period: "custom", from: "2026-10-01" }, "2026-11-22").errors, []);
  assert.deepEqual(parseLedgerQuery({ period: "custom", to: "2026-10-31" }, "2026-11-22").errors, []);
  // A date that isn't one is its own error, and the range still doesn't widen to every line.
  const bad = parseLedgerQuery({ period: "custom", from: "2026-02-31" }, "2026-11-22");
  assert.deepEqual(bad.errors, ["from must be a date formatted YYYY-MM-DD"]);
  assert.equal(bad.query.from, "2026-11-01");
});

test("the push form carries the dates the page showed, not the preset's name (CR-223)", () => {
  const shown = parseLedgerQuery({ period: "this_month" }, "2026-11-30").query;
  const fields = pushFormFields(shown);
  assert.deepEqual(fields, { period: "custom", from: "2026-11-01", to: "2026-11-30", type: "", batch: "" });
  // Clicked after midnight: the push still reads November.
  const clicked = parseLedgerQuery(fields, "2026-12-01", "all");
  assert.deepEqual(clicked.errors, []);
  assert.deepEqual([clicked.query.from, clicked.query.to], ["2026-11-01", "2026-11-30"]);
  // All periods stays all (custom with no dates is refused), and type and batch travel as they were.
  const batch = parseLedgerQuery({ batch: "GLX-20261030-001", type: "renewal" }, "2026-11-30", "all").query;
  assert.deepEqual(pushFormFields(batch), { period: "all", from: "", to: "", type: "renewal", batch: "GLX-20261030-001" });
  assert.deepEqual(parseLedgerQuery(pushFormFields(batch), "2026-12-01", "all").errors, []);
});
