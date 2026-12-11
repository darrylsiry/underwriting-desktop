// Referral rules: deterministic checks an underwriter's authority depends on.
// "refer" flags must be cleared with a written note before quoting; "warn" flags
// are things to look at. Pure module (no database) so node:test can load it.
import { moneyExact as money } from "./format.ts";   // exact: a flag's detail must stay as it was, or its clearance lapses
import type { ExpiringPolicy } from "./renewal-compare";
import type { Extraction, Loss, SubmissionData } from "./submission";
import { ASSUMED_INPUTS, UW_AUTHORITY_PCT, type Clearance, type RatingInputs, type ScheduleItem } from "./worksheet.ts";   // .ts: worksheet.ts is pure too

export type Flag = { code: string; severity: "refer" | "warn"; title: string; detail: string };

/**
 * A claim row ingestion couldn't put in the loss history (no date, or a date or amount it couldn't read), as written (CR-226).
 * The ingestion service sends these as `unread_losses`; files stored before it did have none.
 */
export type UnreadLoss = { date: string; description: string; incurred: string; status: string; source_document: string };

export type ReferralContext = {
  data: SubmissionData;
  extraction: Pick<Extraction, "fields" | "documents"> & { unread_losses?: UnreadLoss[] };
  correctedFields: string[];
  /** Values the underwriter confirmed without changing (UX-088): they settle an inference or an assumption like a correction. */
  confirmedFields?: string[];
  inputs: RatingInputs;
  schedule: ScheduleItem[];
  /** A renewal's claim totals from the expiring policy. A prior-system policy has these and no individual loss rows (CR-101). */
  expiringLosses?: ExpiringPolicy["losses"];
};


/** Class codes that are roofing: the referral below, the quote's endorsement and the synthetic book all read this (CR-061). */
export const ROOFING_CLASSES: readonly string[] = ["98677"];

export const LIMITS = {
  largeOpenClaim: 100_000,
  claimCount: 3,
  noCoiSubPct: 25,
  heavySubPct: 50,
  heightFt: 50,
  receipts: 15_000_000,
  occurrenceLimit: 1_000_000,
  scheduleAuthorityPct: UW_AUTHORITY_PCT,
  experienceMod: 1,
  newVentureYears: 3,
};

/**
 * Whether a claim is still open. Loss runs write status many ways ("O", "OPEN-LIT", "Reopened",
 * "Pending", "Closed - paid", "CWP"); ingestion normalizes what it recognizes, and here anything
 * not recognizably closed counts as open, so a large claim of unknown status is referred (CR-030).
 */
export function isOpenLoss(status: string | null | undefined): boolean {
  return !/^\s*(c|cl|clsd|closed|paid|settled|denied|declined|cwp|cwop|withdrawn)\b/i.test(status ?? "");
}

/**
 * A clearance only covers the facts it was given for: if the flag's detail changed since
 * (height 55 ft -> 150 ft, receipts $15M -> $80M), the referral is open again.
 */
/**
 * On a bound file any clearance counts. The quote couldn't be issued with the flag open, so one given for other
 * facts means the worksheet moved on after that quote and was cleared again, replacing the note it was issued under (CR-138).
 */
export function clearanceStatus(flag: Flag, clearance: Clearance | undefined, bound = false): "cleared" | "stale" | "open" {
  if (!clearance) return "open";
  return bound || clearance.detail === flag.detail ? "cleared" : "stale";
}

/**
 * Which inputs rest on an assumption, not the submission: the warning and the workbench's tags read this, so they can't disagree (UX-077).
 * One the underwriter confirmed with the broker is no longer an assumption (UX-088).
 */
export const assumedInputs = (data: SubmissionData, inputs: RatingInputs, confirmed: string[] = []) =>
  ASSUMED_LABELS.filter(({ key }) => data.operations?.[key] == null && inputs[key] === ASSUMED_INPUTS[key] && !confirmed.includes(`operations.${key}`));

const ASSUMED_LABELS: { key: keyof typeof ASSUMED_INPUTS; text: string }[] = [
  { key: "max_height_ft", text: "max height 0 ft" },
  { key: "subcontracted_pct", text: "subcontracted 0%" },
  { key: "residential_pct", text: "residential 0%" },
  { key: "subcontractor_coi_required", text: "COIs required from subs" },
];

/** A clearance's audit before and after: one referral going from open to cleared, so the audit viewer shows one row keyed by the rule code (CR-053). */
export function clearanceAudit(flag: Flag, clearance: Clearance): { before: object; after: object } {
  return {
    before: { [flag.code]: { status: "open" } },
    after: { [flag.code]: { status: "cleared", by: clearance.by, note: clearance.note, detail: clearance.detail } },
  };
}

export function referralFlags(ctx: ReferralContext): Flag[] {
  const { data, inputs, schedule } = ctx;
  const losses: Loss[] = data.loss_history ?? [];
  const flags: Flag[] = [];
  const add = (code: string, severity: Flag["severity"], title: string, detail: string) =>
    flags.push({ code, severity, title, detail });

  const bigOpen = losses.filter((l) => isOpenLoss(l.status) && l.incurred >= LIMITS.largeOpenClaim);
  if (bigOpen.length) {
    add("LARGE_OPEN_CLAIM", "refer", "Large open claim",
      bigOpen.map((l) => `${l.date}: ${l.description} (${money(l.incurred)} incurred, open)`).join("; "));
  }
  // A prior-system policy gives totals only. They can't say whether an open claim reaches the large-claim
  // limit, so any open claim refers until someone has looked at it (CR-101).
  const expiring = ctx.expiringLosses;
  if (!losses.length && expiring && expiring.open_claims > 0) {
    add("OPEN_CLAIMS_NO_DETAIL", "refer", "Open claims, no detail",
      `${expiring.open_claims} open of ${expiring.claims} claims on the expiring policy, ${money(expiring.incurred)} incurred; no claim detail on file, so their size isn't known`);
  }
  if (Math.max(losses.length, expiring?.claims ?? 0) >= LIMITS.claimCount) {
    const total = losses.reduce((s, l) => s + l.incurred, 0);
    // The loss-row wording is what existing clearances hold, so it stays whenever the rows tell the whole story.
    add("LOSS_FREQUENCY", "refer", "Loss frequency", expiring && expiring.claims > losses.length
      ? `${expiring.claims} claims on the expiring policy, ${money(expiring.incurred)} incurred`
      : `${losses.length} claims in the loss history, ${money(total)} incurred`);
  }
  // CR-226: a claim row ingestion couldn't read never reached the two rules above, however large or open it is.
  const unreadRows = ctx.extraction.unread_losses ?? [];
  if (unreadRows.length) {
    add("LOSS_ROW_NOT_READ", "refer", "Loss row not read",
      unreadRows.map((l) => `${l.source_document}: ${l.description || "no description"} (${l.date || "no date"}, ${l.incurred || "no amount"}, ${l.status || "no status"})`).join("; ")
      + `; not in the loss history, so the large-claim and frequency rules haven't counted ${unreadRows.length === 1 ? "it" : "them"}`);
  }
  if (inputs.subcontracted_pct >= LIMITS.noCoiSubPct && !inputs.subcontractor_coi_required) {
    add("UNINSURED_SUBS", "refer", "Subcontractors without COIs",
      `${inputs.subcontracted_pct}% of work subcontracted and certificates of insurance aren't required`);
  } else if (inputs.subcontracted_pct >= LIMITS.heavySubPct) {
    add("HEAVY_SUBCONTRACTING", "warn", "Heavy subcontracting",
      `${inputs.subcontracted_pct}% of work subcontracted; confirm subs' limits and additional-insured wording`);
  }
  if (inputs.states.includes("NY")) {
    add("NY_LABOR_LAW", "refer", "New York operations",
      "Labor Law 240/241 (scaffold law) exposure; requires manager approval and Action Over review");
  }
  if (inputs.max_height_ft >= LIMITS.heightFt) {
    add("HEIGHT", "refer", "Work at height", `Maximum working height ${inputs.max_height_ft} ft (limit ${LIMITS.heightFt} ft)`);
  }
  if (ROOFING_CLASSES.includes(inputs.class_code)) {
    add("ROOFING", "refer", "Roofing class", `Roofing (${inputs.class_code}) is written only with manager approval`);
  }
  if (inputs.gross_receipts > LIMITS.receipts) {
    add("LARGE_ACCOUNT", "refer", "Above receipts authority", `${money(inputs.gross_receipts)} gross receipts (authority ${money(LIMITS.receipts)})`);
  }
  if (inputs.occurrence_limit > LIMITS.occurrenceLimit) {
    add("HIGH_LIMITS", "refer", "Limits above authority", `${money(inputs.occurrence_limit)} per occurrence (authority ${money(LIMITS.occurrenceLimit)})`);
  }
  const total = schedule.reduce((s, i) => s + i.pct, 0);
  if (Math.abs(total) > LIMITS.scheduleAuthorityPct) {
    add("SCHEDULE_AUTHORITY", "refer", "Schedule mod above authority",
      `Total schedule ${total > 0 ? "+" : ""}${total}% (authority ±${LIMITS.scheduleAuthorityPct}%)`);
  }

  // A schedule credit needs a reason per category. This multiplies the premium the same way, so its clearance note is its reason (CR-161).
  if (inputs.experience_mod < LIMITS.experienceMod) {
    add("EXPERIENCE_MOD", "refer", "Experience credit",
      `Experience mod ${inputs.experience_mod.toFixed(2)} (${Math.round((1 - inputs.experience_mod) * 100)}% credit); confirm it against the bureau worksheet`);
  }

  // The assumptions are the lowest-rated bands and can never trip HEIGHT or UNINSURED_SUBS, so they aren't silent (CR-112).
  const assumed = assumedInputs(data, inputs, ctx.confirmedFields);
  if (assumed.length) {
    add("ASSUMED_INPUTS", "warn", "Inputs assumed, not stated",
      `Not stated in the submission, so rated as: ${assumed.map((a) => a.text).join(", ")}. Confirm with the broker.`);
  }

  const years = data.applicant?.years_in_business;
  if (typeof years === "number" && years < LIMITS.newVentureYears) {
    add("NEW_VENTURE", "warn", "New venture", `${years} year(s) in business`);
  }
  // The warning is about the class Claude inferred; once the underwriter corrected it (on intake or
  // by changing the class on the workbench) it no longer applies (CR-055).
  const classMeta = ctx.extraction.fields["operations.class_code"];
  const vouched = ctx.correctedFields.includes("operations.class_code") || !!ctx.confirmedFields?.includes("operations.class_code");   // UX-088
  if (classMeta?.basis === "inferred" && !vouched && String(classMeta.value) === inputs.class_code) {
    add("CLASS_INFERRED", "warn", "Class code inferred", `Class ${classMeta.value} was inferred from "${classMeta.snippet}"; confirm with the broker`);
  }
  // Loss runs are asked for whether or not tenure is known; a younger business is asked for all of its years (CR-062).
  // One nobody read isn't on file: its claims never reached the rules above (CR-147). Rows stored without a method were read.
  const lossRuns = ctx.extraction.documents.filter((d) => d.doc_type === "loss_run");
  const unread = lossRuns.filter((d) => d.method === "not_read").map((d) => d.filename);
  if (unread.length) {
    // CR-212: nothing reads a stored file's documents again, so the underwriter is the one to read it.
    add("NO_LOSS_RUNS", "warn", "Loss run not read", `${unread.join(", ")} was not read when the file came in, so its claims aren't in the loss history; open it and add them on intake before quoting, or request ${lossRunYears(years)} of currently valued loss runs`);
  } else if (!lossRuns.length) {
    add("NO_LOSS_RUNS", "warn", "No loss runs", `No loss run was submitted; request ${lossRunYears(years)} of currently valued loss runs`);
  }
  return flags;
}

/** How much loss history to ask for: five years, or every year of a business younger than that. */
export function lossRunYears(yearsInBusiness: unknown): string {
  if (yearsInBusiness === 0) return "all months in business (under a year)";   // CR-198: not "all 0 years"
  return typeof yearsInBusiness === "number" && yearsInBusiness < 5
    ? `all ${yearsInBusiness} year${yearsInBusiness === 1 ? "" : "s"} in business`
    : "5 years";
}
