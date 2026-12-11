// The underwriting worksheet: rating inputs (the rating service's RatingInput),
// schedule credits/debits with written reasons, and helpers to build and parse them.
// Pure module (type-only imports) so node:test can load it directly.
import type { SubmissionData } from "./submission";

/** RatingInput.gross_receipts' cap in the rating service (services/rating/app/engine.py). */
export const MAX_GROSS_RECEIPTS = 10_000_000_000;

export type RatingInputs = {
  class_code: string;
  gross_receipts: number;
  states: string[];
  home_state: string;
  occurrence_limit: number;
  aggregate_limit: number;
  deductible: number;
  residential_pct: number;
  subcontracted_pct: number;
  subcontractor_coi_required: boolean;
  max_height_ft: number;
  experience_mod: number;
};

export type ScheduleItem = { category: string; pct: number; rationale: string };
/** `detail` is the flag text that was cleared; older clearances (before CR-005) have none. */
export type Clearance = { by: string; at: string; note: string; detail?: string };

/** Schedule rating categories (IRPM-style). Each allows a credit or debit up to MAX_CATEGORY_PCT. */
export const SCHEDULE_CATEGORIES = [
  { key: "management", label: "Management experience" },
  { key: "safety", label: "Safety program & training" },
  { key: "subcontractor_controls", label: "Subcontractor controls (COIs, contracts)" },
  { key: "equipment", label: "Equipment & premises" },
  { key: "loss_experience", label: "Loss experience not reflected in mods" },
  { key: "classification", label: "Classification peculiarities" },
] as const;
export const MAX_CATEGORY_PCT = 10;
/** Total schedule beyond this needs a referral (rating itself allows ±25%). */
export const UW_AUTHORITY_PCT = 15;

export const INPUT_DEFS: { key: keyof RatingInputs; label: string; kind: "text" | "money" | "pct" | "int" | "states" | "state" | "bool" | "mod" }[] = [
  { key: "class_code", label: "Class code", kind: "text" },
  { key: "gross_receipts", label: "Gross receipts", kind: "money" },
  { key: "states", label: "States of operation", kind: "states" },
  { key: "home_state", label: "Home state (SL tax)", kind: "state" },
  { key: "occurrence_limit", label: "Each occurrence", kind: "money" },
  { key: "aggregate_limit", label: "General aggregate", kind: "money" },
  { key: "deductible", label: "Deductible", kind: "money" },
  { key: "residential_pct", label: "Residential %", kind: "pct" },
  { key: "subcontracted_pct", label: "Subcontracted %", kind: "pct" },
  { key: "subcontractor_coi_required", label: "COIs required from subs", kind: "bool" },
  { key: "max_height_ft", label: "Max height (ft)", kind: "int" },
  { key: "experience_mod", label: "Experience mod", kind: "mod" },
];

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** The worksheet changed since this form was rendered. */
export class StaleWorksheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaleWorksheetError";
  }
}

/** A validation error that names the form field it is about, so the form can show it under that input (UX-001). */
export class FieldError extends Error {
  readonly field: string;   // a plain property: node's strip-only TS mode (the tests) has no parameter properties
  constructor(message: string, field: string) {
    super(message);
    this.name = "FieldError";
    this.field = field;
  }
}

/**
 * What the worksheet assumes for an operations input the broker never stated. Each is the
 * lowest-rated band rather than a neutral value, so `referralFlags` warns while one is in use (CR-112).
 */
export const ASSUMED_INPUTS = { max_height_ft: 0, subcontracted_pct: 0, residential_pct: 0, subcontractor_coi_required: true } as const;

/** Seed rating inputs from the reviewed submission; unknowns get the assumptions above. */
export function inputsFromSubmission(data: SubmissionData): RatingInputs {
  const ops = data.operations ?? {};
  const pol = data.policy ?? {};
  return {
    class_code: String(ops.class_code ?? ""),
    gross_receipts: num(ops.gross_receipts, 0),
    states: Array.isArray(ops.states) ? (ops.states as string[]) : [],
    home_state: String(data.applicant?.state ?? ""),
    occurrence_limit: num(pol.occurrence_limit, 1_000_000),
    aggregate_limit: num(pol.aggregate_limit, 2_000_000),
    deductible: num(pol.deductible, 0),
    residential_pct: num(ops.residential_pct, ASSUMED_INPUTS.residential_pct),
    subcontracted_pct: num(ops.subcontracted_pct, ASSUMED_INPUTS.subcontracted_pct),
    subcontractor_coi_required: typeof ops.subcontractor_coi_required === "boolean" ? ops.subcontractor_coi_required : ASSUMED_INPUTS.subcontractor_coi_required,
    max_height_ft: num(ops.max_height_ft, ASSUMED_INPUTS.max_height_ft),
    experience_mod: 1,
  };
}

/** A factor with at most two decimals: 1, 0.95, .9, 1.10. */
const MOD_PATTERN = /^\d*\.?\d{0,2}$/;

/** CR-242: the workbench offers the active rates' limit pairs as one select, valued "occurrence/aggregate". */
export const LIMITS_FIELD = "limits";
export const limitsValue = (occurrence: number, aggregate: number) => `${occurrence}/${aggregate}`;

/** The control a refusal belongs under: either limit, on a form that chose them as a pair, is the pair's select. */
export const formField = (field: string, form: Record<string, string>) =>
  form[LIMITS_FIELD] && (field === "occurrence_limit" || field === "aggregate_limit") ? LIMITS_FIELD : field;

export function parseInputs(submitted: Record<string, string>): RatingInputs {
  const pair = submitted[LIMITS_FIELD]?.match(/^(\d+)\/(\d+)$/);
  const form = pair ? { ...submitted, occurrence_limit: pair[1], aggregate_limit: pair[2] } : submitted;
  const out = {} as Record<string, unknown>;
  for (const def of INPUT_DEFS) {
    const raw = (form[def.key] ?? "").trim();
    const label = def.label;
    switch (def.kind) {
      case "text":
        if (!raw) throw new FieldError(`${label} is required`, def.key);
        out[def.key] = raw;
        break;
      case "state":
        if (!/^[A-Za-z]{2}$/.test(raw)) throw new FieldError(`${label}: use a 2-letter state code`, def.key);
        out[def.key] = raw.toUpperCase();
        break;
      case "states": {
        const states = raw.split(/[\s,;/]+/).filter(Boolean).map((s) => s.toUpperCase());
        if (!states.length || !states.every((s) => /^[A-Z]{2}$/.test(s))) throw new FieldError(`${label}: use 2-letter state codes`, def.key);
        out[def.key] = [...new Set(states)];
        break;
      }
      case "bool":
        out[def.key] = raw === "yes";
        break;
      case "mod": {
        // Two decimals everywhere: what's shown is what's rated, so a later save can't round it and move the premium (CR-104).
        const n = Number(raw);
        if (!MOD_PATTERN.test(raw) || !Number.isFinite(n) || n <= 0) throw new FieldError(`${label}: enter a factor with up to two decimals, like 0.95 or 1.10`, def.key);
        out[def.key] = n;
        break;
      }
      default: {
        // Formatted values are fine: the form shows "$2,300,000" and "100%" (UX-004).
        const n = Number(raw.replace(/[$,%\s]/g, ""));
        if (!raw || !Number.isFinite(n) || n < 0) throw new FieldError(`${label}: "${raw}" is not a number`, def.key);
        if (def.kind === "pct" && n > 100) throw new FieldError(`${label}: must be 0–100`, def.key);
        out[def.key] = Math.round(n);
        // Checked here so it lands under the field; the rating service would refuse it with a banner of raw validation (CR-130).
        if (def.key === "gross_receipts" && out[def.key] === 0) throw new FieldError(`${label} must be more than zero`, def.key);
        if (def.key === "gross_receipts" && n > MAX_GROSS_RECEIPTS) throw new FieldError(`${label} must be $${MAX_GROSS_RECEIPTS.toLocaleString("en-US")} or less`, def.key);   // CR-150
      }
    }
  }
  return out as RatingInputs;
}

/** Read schedule rows from the form; any non-zero credit or debit needs a written reason. */
export function parseSchedule(form: Record<string, string>): ScheduleItem[] {
  const items: ScheduleItem[] = [];
  for (const c of SCHEDULE_CATEGORIES) {
    const raw = (form[`schedule.${c.key}.pct`] ?? "").trim() || "0";
    const pct = Number(raw.replace("%", ""));
    const rationale = (form[`schedule.${c.key}.rationale`] ?? "").trim();
    if (!Number.isInteger(pct) || Math.abs(pct) > MAX_CATEGORY_PCT) {
      throw new FieldError(`${c.label}: enter a whole percent between -${MAX_CATEGORY_PCT} (credit) and +${MAX_CATEGORY_PCT} (debit)`, `schedule.${c.key}.pct`);
    }
    if (pct !== 0 && rationale.length < 10) throw new FieldError(`${c.label}: write at least 10 characters explaining the ${pct < 0 ? "credit" : "debit"}`, `schedule.${c.key}.rationale`);
    if (pct !== 0) items.push({ category: c.key, pct, rationale });
  }
  return items;
}

export const scheduleTotal = (items: ScheduleItem[]) => items.reduce((sum, i) => sum + i.pct, 0);
export const scheduleMod = (items: ScheduleItem[]) => Math.round((1 + scheduleTotal(items) / 100) * 100) / 100;

/** What a rate version can rate (CR-236, CR-242), read from the rating service's own tables, so nothing here copies them. */
export type RateTerms = {
  version: string;
  classes: Set<string>;
  states: string[];                       // territory factor keys
  taxStates: string[];                    // home states with a surplus lines tax rate
  limits: [number, number][];             // occurrence / aggregate pairs with an ILF
  experienceMod: [number, number] | null;
  scheduleMod: [number, number] | null;
};

/** RateTerms from the rating service's GET /rate-versions/{id}. */
export function rateTermsOf(v: {
  label: string; classes: { class_code: string }[]; factors: { factor: string; key: string }[]; parameters: { name: string; value: number }[];
}): RateTerms {
  const keys = (factor: string) => v.factors.filter((f) => f.factor === factor).map((f) => f.key).sort();
  const param = (name: string) => v.parameters.find((p) => p.name === name)?.value;
  const range = (lo: string, hi: string): [number, number] | null => {
    const [a, b] = [param(lo), param(hi)];
    return a == null || b == null ? null : [a, b];
  };
  return {
    version: v.label,
    classes: new Set(v.classes.map((c) => String(c.class_code))),
    states: keys("territory"),
    taxStates: v.parameters.filter((p) => p.name.startsWith("sl_tax.")).map((p) => p.name.slice("sl_tax.".length)).sort(),
    limits: keys("ilf").map((k) => k.split("/").map(Number) as [number, number]).sort((x, y) => x[0] - y[0] || x[1] - y[1]),
    experienceMod: range("experience_mod_min", "experience_mod_max"),
    scheduleMod: range("schedule_mod_min", "schedule_mod_max"),
  };
}

const listed = (items: string[], last: "and" | "or") => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
const dollars = (n: number) => `$${n.toLocaleString("en-US")}`;
const signedPct = (n: number) => `${n > 0 ? "+" : ""}${n}%`;

/**
 * Refuse, under its field, a value the active rate version can't rate (CR-242) or a mod outside its range (CR-236).
 * Checked before the save: the rating service would refuse it only after the inputs were written, in the engine's
 * words, and the last premium would go. A table the version doesn't carry isn't checked; the rating decides.
 */
export function checkRateable(inputs: RatingInputs, schedule: ScheduleItem[], terms: RateTerms): void {
  const on = `rates ${terms.version}`;
  if (terms.classes.size && !terms.classes.has(inputs.class_code)) {
    throw new FieldError(`Class code ${inputs.class_code} isn't on ${on}. Pick a class from the list.`, "class_code");
  }
  const states = inputs.states.filter((s) => !terms.states.includes(s));
  if (terms.states.length && states.length) {
    throw new FieldError(`States of operation: ${on} don't cover ${listed(states, "or")}. They cover ${listed(terms.states, "and")}.`, "states");
  }
  if (terms.taxStates.length && !terms.taxStates.includes(inputs.home_state)) {
    throw new FieldError(`Home state (SL tax): ${on} have no surplus lines tax rate for ${inputs.home_state}. They have one for ${listed(terms.taxStates, "and")}.`, "home_state");
  }
  if (terms.limits.length && !terms.limits.some(([o, a]) => o === inputs.occurrence_limit && a === inputs.aggregate_limit)) {
    const aggregates = terms.limits.filter(([o]) => o === inputs.occurrence_limit).map(([, a]) => dollars(a));
    if (!aggregates.length) {
      throw new FieldError(`Each occurrence: ${on} carry ${listed([...new Set(terms.limits.map(([o]) => dollars(o)))], "or")}.`, "occurrence_limit");
    }
    throw new FieldError(`General aggregate: with ${dollars(inputs.occurrence_limit)} each occurrence, ${on} carry ${listed(aggregates, "or")}.`, "aggregate_limit");
  }
  if (terms.experienceMod) {
    const [lo, hi] = terms.experienceMod;
    if (inputs.experience_mod < lo || inputs.experience_mod > hi) {
      throw new FieldError(`Experience mod: ${on} allow ${lo.toFixed(2)} to ${hi.toFixed(2)}.`, "experience_mod");
    }
  }
  if (terms.scheduleMod) {
    const [lo, hi] = terms.scheduleMod;
    const [mod, total] = [scheduleMod(schedule), scheduleTotal(schedule)];
    if (total !== 0 && (mod < lo || mod > hi)) {
      // Under the last category pushing that way: on a form filled top to bottom, likely the one just typed.
      const last = schedule.filter((i) => Math.sign(i.pct) === Math.sign(total)).at(-1)!;
      throw new FieldError(`Schedule total ${signedPct(total)}: ${on} allow ${signedPct(Math.round((lo - 1) * 100))} to ${signedPct(Math.round((hi - 1) * 100))}. Reduce a ${total < 0 ? "credit" : "debit"}.`,
        `schedule.${last.category}.pct`);
    }
  }
}

/**
 * CR-242: what on an intake the active rates can't rate, by the intake field it was read from, so the underwriter
 * hears it before accepting rather than at Save & rate. A warning, not a doubt "Looks right" settles: the broker may
 * be asked for other limits, or the state declined. Half a limit pair isn't checked; "Required for rating" covers it.
 */
export function rateWarnings(data: SubmissionData, terms: RateTerms): Record<string, string> {
  const out: Record<string, string> = {};
  const on = `rates ${terms.version}`;
  const listedStates = Array.isArray(data.operations?.states) ? (data.operations.states as unknown[]).map((v) => String(v).toUpperCase()) : [];
  const states = listedStates.filter((st) => !terms.states.includes(st));
  if (terms.states.length && states.length) out["operations.states"] = `Rates ${terms.version} don't cover ${listed(states, "or")}`;
  const home = String(data.applicant?.state ?? "").toUpperCase();
  if (terms.taxStates.length && home && !terms.taxStates.includes(home)) out["applicant.state"] = `Rates ${terms.version} have no surplus lines tax rate for ${home}`;
  const [o, a] = [data.policy?.occurrence_limit, data.policy?.aggregate_limit];
  if (terms.limits.length && typeof o === "number" && typeof a === "number" && !terms.limits.some(([x, y]) => x === o && y === a)) {
    const aggregates = terms.limits.filter(([x]) => x === o).map(([, y]) => dollars(y));
    if (aggregates.length) out["policy.aggregate_limit"] = `With ${dollars(o)} each occurrence, ${on} carry ${listed(aggregates, "or")}`;
    else out["policy.occurrence_limit"] = `Rates ${terms.version} carry ${listed([...new Set(terms.limits.map(([x]) => dollars(x)))], "or")} each occurrence`;
  }
  return out;
}

/** Schedule in a fixed key order, for comparing a stored (jsonb, keys reordered) schedule with a parsed one. */
export function scheduleKey(schedule: ScheduleItem[]): string {
  return JSON.stringify(schedule.map((s) => [s.category, s.pct, s.rationale]));
}

/**
 * Fingerprint of what a Save & rate form was rendered from: inputs and schedule with its reasons, in
 * a fixed key order. A save from an older form is refused rather than reverting someone's edits (CR-017).
 */
export function worksheetFingerprint(inputs: RatingInputs, schedule: ScheduleItem[]): string {
  return JSON.stringify([INPUT_DEFS.map((d) => inputs[d.key]), scheduleKey(schedule)]);
}

/** Fingerprint of what a rating used. Fixed key order: jsonb doesn't preserve object key order. */
export function inputsHash(inputs: RatingInputs, schedule: ScheduleItem[]): string {
  return JSON.stringify([INPUT_DEFS.map((d) => inputs[d.key]), schedule.map((s) => [s.category, s.pct])]);
}

/** The unit shown beside a rating input (UX-004): `$` before money, `%` or `ft` after. */
export function inputUnit(def: (typeof INPUT_DEFS)[number]): "$" | "%" | "ft" | null {
  return def.kind === "money" ? "$" : def.kind === "pct" ? "%" : def.key === "max_height_ft" ? "ft" : null;
}

export type InputChange = { key: string; label: string; from: unknown; to: unknown };

/** What differs between two worksheets (UX-003): rating inputs by definition, then schedule categories by percent. */
export function inputChanges(a: { inputs: RatingInputs; schedule: ScheduleItem[] }, b: { inputs: RatingInputs; schedule: ScheduleItem[] }): InputChange[] {
  const out: InputChange[] = [];
  for (const d of INPUT_DEFS) {
    if (JSON.stringify(a.inputs[d.key]) !== JSON.stringify(b.inputs[d.key])) out.push({ key: d.key, label: d.label, from: a.inputs[d.key], to: b.inputs[d.key] });
  }
  const pct = (items: ScheduleItem[], key: string) => items.find((s) => s.category === key)?.pct ?? 0;
  for (const c of SCHEDULE_CATEGORIES) {
    const [from, to] = [pct(a.schedule, c.key), pct(b.schedule, c.key)];
    if (from !== to) out.push({ key: `schedule.${c.key}`, label: `${c.label} (schedule)`, from: `${from > 0 ? "+" : ""}${from}%`, to: `${to > 0 ? "+" : ""}${to}%` });
  }
  return out;
}

export type Chip = { label: string; tone: "done" | "action" | "attention" | "quiet"; href?: string };

/**
 * The two header chips a file carries (UX-003): the commercial one persists (`Quoted · Q-… v1`,
 * `Bound · GL-…`), the worksheet one says where the rating stands. The workbench and the renewal
 * comparison both render this pair so the vocabulary is one.
 */
export function worksheetChips(f: {
  policyNumber?: string | null; quote?: { number: string; version: number; state?: string } | null; quoteCurrent?: boolean;
  hasRating: boolean; rated: boolean; ready: boolean; openReferrals: number;
}): { commercial: Chip | null; worksheet: Chip | null } {
  const commercial: Chip | null = f.policyNumber ? { label: `Bound · ${f.policyNumber}`, tone: "done" }
    : f.quote?.state === "expired" ? { label: `Expired · ${f.quote.number} v${f.quote.version}`, tone: "attention" }
    : f.quote?.state === "not_taken" ? { label: `Not taken · ${f.quote.number} v${f.quote.version}`, tone: "quiet" }
    : f.quote ? { label: `Quoted · ${f.quote.number} v${f.quote.version}`, tone: "action" } : null;
  if (f.policyNumber) return { commercial, worksheet: null };
  const worksheet: Chip | null = !f.hasRating ? { label: "Not rated", tone: "quiet" }
    : !f.rated ? { label: "Rating out of date", tone: "attention" }
    : !f.ready ? { label: `${f.openReferrals} referral${f.openReferrals === 1 ? "" : "s"} open`, tone: "attention", href: "#referrals" }
    : f.quote && f.quoteCurrent ? null   // the quote says it: the worksheet is exactly what was quoted
    : f.quote ? { label: "Differs from quote", tone: "attention" }
    : { label: "Ready to quote", tone: "done" };
  return { commercial, worksheet };
}
