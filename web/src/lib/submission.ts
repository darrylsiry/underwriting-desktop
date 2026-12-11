// The canonical submission schema (see samples/README.md and the ingestion
// service's app/schema.py) plus helpers for the intake review screen.
import { moneyExact } from "./format.ts";
import { isIsoDate, whenDate } from "./time.ts";

export type FieldType = "str" | "state" | "states" | "int" | "money" | "pct" | "bool" | "date";
export type FieldDef = { path: string; label: string; type: FieldType };

export const SECTIONS: { key: string; title: string; fields: FieldDef[] }[] = [
  { key: "applicant", title: "Applicant", fields: [
    { path: "applicant.name", label: "Named insured", type: "str" },
    { path: "applicant.dba", label: "DBA", type: "str" },
    { path: "applicant.street", label: "Street", type: "str" },
    { path: "applicant.city", label: "City", type: "str" },
    { path: "applicant.state", label: "State", type: "state" },
    { path: "applicant.zip", label: "ZIP", type: "str" },
    { path: "applicant.fein", label: "FEIN", type: "str" },
    { path: "applicant.entity_type", label: "Entity type", type: "str" },
    { path: "applicant.years_in_business", label: "Years in business", type: "int" },
    { path: "applicant.website", label: "Website", type: "str" },
  ] },
  { key: "operations", title: "Operations", fields: [
    { path: "operations.description", label: "Description", type: "str" },
    { path: "operations.class_code", label: "Class code", type: "str" },
    { path: "operations.states", label: "States of operation", type: "states" },
    { path: "operations.gross_receipts", label: "Gross receipts", type: "money" },
    { path: "operations.payroll", label: "Payroll", type: "money" },
    { path: "operations.employees", label: "Employees", type: "int" },
    { path: "operations.subcontracted_pct", label: "Subcontracted %", type: "pct" },
    { path: "operations.subcontractor_coi_required", label: "COIs required from subs", type: "bool" },
    { path: "operations.residential_pct", label: "Residential %", type: "pct" },
    { path: "operations.new_construction_pct", label: "New construction %", type: "pct" },
    { path: "operations.max_height_ft", label: "Max height (ft)", type: "int" },
    { path: "operations.wrap_up_projects", label: "Wrap-up projects", type: "bool" },
  ] },
  { key: "policy", title: "Coverage requested", fields: [
    { path: "policy.effective_date", label: "Effective", type: "date" },
    { path: "policy.expiration_date", label: "Expiration", type: "date" },
    { path: "policy.occurrence_limit", label: "Each occurrence", type: "money" },
    { path: "policy.aggregate_limit", label: "General aggregate", type: "money" },
    { path: "policy.products_aggregate_limit", label: "Products-completed ops agg.", type: "money" },
    { path: "policy.deductible", label: "Deductible", type: "money" },
  ] },
  { key: "producer", title: "Producer", fields: [
    { path: "producer.agency", label: "Agency", type: "str" },
    { path: "producer.contact", label: "Contact", type: "str" },
    { path: "producer.email", label: "Email", type: "str" },
    { path: "producer.phone", label: "Phone", type: "str" },
  ] },
  { key: "prior", title: "Prior insurance", fields: [
    { path: "prior.carrier", label: "Prior carrier", type: "str" },
    { path: "prior.premium", label: "Prior premium", type: "money" },
  ] },
];

export const FIELD_DEFS = SECTIONS.flatMap((s) => s.fields);

/** Fields the rating service needs (matches REQUIRED_FOR_RATING in ingestion). */
export const REQUIRED_FOR_RATING = [
  "operations.class_code", "operations.gross_receipts", "operations.states", "applicant.state",
  "policy.occurrence_limit", "policy.aggregate_limit",
];

export type Value = string | number | boolean | string[] | null;
export type Loss = { date: string; description: string; incurred: number; status: string };
export type SubmissionData = Record<string, Record<string, Value>> & { loss_history: Loss[] };

export type FieldMeta = {
  value: Value;
  confidence: number;
  method: "form_field" | "claude" | "not_read";
  basis: "stated" | "inferred";
  source_document: string;
  snippet: string;
};

/** What the ingestion service calls a document (services/ingestion/app/documents.py). */
export type DocType = "acord_application" | "acord_application_flattened" | "application" | "loss_run" | "supplemental_questionnaire" | "broker_email" | "other";

export type Extraction = {
  submission: SubmissionData;
  fields: Record<string, FieldMeta>;
  conflicts: { path: string; chosen: Value; others: { value: Value; source_document: string; method: string }[] }[];
  missing_for_rating: string[];
  documents: { filename: string; doc_type: DocType; parent: string | null; method: FieldMeta["method"] }[];
  notes: string[];
  warnings: string[];
  claude: { model: string; usage: { input_tokens: number; output_tokens: number } } | null;
};

export function getPath(data: SubmissionData, path: string): Value {
  const [section, name] = path.split(".");
  return (data[section] as Record<string, Value> | undefined)?.[name] ?? null;
}

export function setPath(data: SubmissionData, path: string, value: Value): void {
  const [section, name] = path.split(".");
  (data[section] as Record<string, Value>)[name] = value;
}

export { isIsoDate };   // CR-019, CR-068: one rule for a real calendar date, in lib/time.ts

export function isEmpty(v: Value): boolean {
  return v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

/** A rating field with nothing usable in it: empty, or gross receipts of 0, which the rating service refuses (CR-130). */
export function missingRequired(path: string, value: Value): boolean {
  return REQUIRED_FOR_RATING.includes(path) && (isEmpty(value) || (path === "operations.gross_receipts" && Number(value) === 0));
}

export function missingForRating(data: SubmissionData): string[] {
  return REQUIRED_FOR_RATING.filter((p) => missingRequired(p, getPath(data, p)));
}

/** A FEIN as NN-NNNNNNN whatever its punctuation, so one company is one insured (CR-040). Anything that isn't nine digits stays as typed. */
export function normalizeFein(raw: string): string {
  const text = raw.trim();
  const digits = text.replace(/\D/g, "");
  return digits.length === 9 ? `${digits.slice(0, 2)}-${digits.slice(2)}` : text;
}

/**
 * CR-206: the FEIN a customer is matched on, or "" when the box holds none. "N/A", "Applied for", a short number and a
 * placeholder like 00-0000000 name no company, so they must never match one: they read as no FEIN on file.
 */
export function feinKey(raw: unknown): string {
  const fein = normalizeFein(String(raw ?? ""));
  return /^\d{2}-\d{7}$/.test(fein) && !/^(\d)\1-\1{7}$/.test(fein) ? fein : "";
}

/** Text shown in an input for a stored value. */
export function toInput(type: FieldType, v: Value): string {
  if (isEmpty(v)) return "";
  if (type === "states") return (v as string[]).join(", ");
  if (type === "bool") return v ? "yes" : "no";
  return String(v);
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const UPLOAD_TOO_LARGE = "Uploads exceed 25 MB in total. Send fewer files or smaller scans.";

/** Parse what the underwriter typed back into the schema type; throws with a readable message. */
export function fromInput(def: FieldDef, raw: string): Value {
  // A form post rewrites each line break as CRLF, so an untouched multi-line value must not read as a correction (CR-154).
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return def.type === "str" ? "" : null;
  switch (def.type) {
    case "str":
      return text;
    case "state":
      if (!/^[A-Za-z]{2}$/.test(text)) throw new Error(`${def.label}: use a 2-letter state code`);
      return text.toUpperCase();
    case "states": {
      const states = text.split(/[\s,;/]+/).filter(Boolean).map((s) => s.toUpperCase());
      if (!states.every((s) => /^[A-Z]{2}$/.test(s))) throw new Error(`${def.label}: use 2-letter state codes`);
      return [...new Set(states)];
    }
    case "int":
    case "money":
    case "pct": {
      const n = Number(text.replace(/[$,%\s]/g, ""));
      if (!Number.isFinite(n) || n < 0) throw new Error(`${def.label}: "${text}" is not a number`);
      if (def.type === "pct" && n > 100) throw new Error(`${def.label}: must be 0–100`);
      return Math.round(n);
    }
    case "bool":
      if (/^(y|yes|true)$/i.test(text)) return true;
      if (/^(n|no|false)$/i.test(text)) return false;
      throw new Error(`${def.label}: answer yes or no`);
    case "date":
      if (!isIsoDate(text)) throw new Error(`${def.label}: use YYYY-MM-DD`);
      return text;
  }
}

export function sameValue(a: Value, b: Value): boolean {
  return JSON.stringify(isEmpty(a) ? null : a) === JSON.stringify(isEmpty(b) ? null : b);
}

/** A field's name as the form shows it, wherever the code only has its path (UX-053). */
export const fieldLabel = (path: string): string => FIELD_DEFS.find((d) => d.path === path)?.label ?? path;

/** A value as the form shows it, for a banner or a history line (UX-053). */
export function fieldValueText(path: string, v: Value): string {
  const def = FIELD_DEFS.find((d) => d.path === path);
  return def ? formatValue(def.type, v) : isEmpty(v) ? "—" : String(v);
}

/** Why a field deserves the underwriter's attention, or null if it looks fine. */
export function attention(path: string, value: Value, meta: FieldMeta | undefined, conflicted: boolean): string | null {
  if (missingRequired(path, value)) return "Required for rating";
  if (isEmpty(value)) return null;
  if (conflicted) return "Documents disagree";
  if (path === "applicant.fein" && !feinKey(value)) return "Not a nine-digit FEIN";   // CR-206: it won't match the customer
  if (!meta) return null;
  if (meta.basis === "inferred") return "Inferred, not stated";
  if (meta.confidence < 0.9) return "Low confidence";
  return null;
}

/**
 * `attention` for the intake screens: a correction settles a doubt, but it doesn't supply a field rating still needs (CR-048).
 * `settled` is a correction, or the underwriter confirming the value as it stands (UX-088).
 */
export function openAttention(path: string, value: Value, meta: FieldMeta | undefined, conflicted: boolean, settled: boolean): string | null {
  const reason = attention(path, value, meta, conflicted);
  return settled && reason !== "Required for rating" ? null : reason;
}

/** Who checked a flagged value and found it right (UX-088), by field path. */
export type Confirmations = Record<string, { by: string; at: string }>;

/** A loss-row value the form sent that can't be stored; `field` is the input it came from (UX-058). */
export class LossInputError extends Error {
  readonly field: string;
  constructor(message: string, field: string) { super(message); this.field = field; }
}

const LOSS_KEY = /^loss\.(\d+|new)\.(date|description|incurred|status|remove)$/;
export const LOSS_STATUSES = ["Open", "Closed"];
const lossDate = (d: string) => (isIsoDate(d) ? whenDate(d) : d);
const lossName = (l: Loss) => `${lossDate(l.date)} ${l.description}`.trim();

/**
 * The loss history as a reopened intake's form sent it (UX-058): each row's incurred and status, rows ticked to remove,
 * and one new row. A row's date and description stay as read. Returns the rows and one line per row that changed.
 */
export function lossesFromForm(rows: Loss[], form: Record<string, string>): { rows: Loss[]; changes: string[] } {
  if (!Object.keys(form).some((k) => LOSS_KEY.test(k))) return { rows, changes: [] };
  const amount = (raw: string, field: string, label: string) => {
    const n = Number(raw.replace(/[$,\s]/g, ""));
    if (!raw.trim() || !Number.isFinite(n) || n < 0) throw new LossInputError(`${label}: "${raw.trim()}" is not an amount`, field);
    return Math.round(n);
  };
  const out: Loss[] = [];
  const changes: string[] = [];
  rows.forEach((l, i) => {
    const key = (f: string) => `loss.${i}.${f}`;
    if (form[key("remove")] === "on") { changes.push(`${lossName(l)} removed`); return; }
    const raw = form[key("incurred")];
    const incurred = raw === undefined ? l.incurred : amount(raw, key("incurred"), `Loss of ${lossDate(l.date)}, incurred`);
    const status = form[key("status")]?.trim() || l.status;
    const moved = [
      ...(incurred !== l.incurred ? [`${moneyExact(l.incurred)} → ${moneyExact(incurred)}`] : []),
      ...(status !== l.status ? [`${l.status} → ${status}`] : []),
    ];
    if (moved.length) changes.push(`${lossName(l)}: ${moved.join(", ")}`);
    out.push({ ...l, incurred, status });
  });
  const date = form["loss.new.date"]?.trim() ?? "", description = form["loss.new.description"]?.trim() ?? "", inc = form["loss.new.incurred"]?.trim() ?? "";
  if (date || description || inc) {
    if (!isIsoDate(date)) throw new LossInputError("New loss: use YYYY-MM-DD for its date", "loss.new.date");
    if (!description) throw new LossInputError("New loss: say what happened", "loss.new.description");
    const added: Loss = { date, description, incurred: amount(inc, "loss.new.incurred", "New loss, incurred"), status: form["loss.new.status"]?.trim() || "Open" };
    out.push(added);
    changes.push(`${lossName(added)} added (${moneyExact(added.incurred)}, ${added.status})`);
  }
  return { rows: out, changes };
}

export function formatValue(type: FieldType, v: Value): string {
  if (isEmpty(v)) return "—";
  if (type === "money") return moneyExact(v as string | number);
  if (type === "pct") return `${v}%`;
  return toInput(type, v);
}

/** Why a file in `status` can't take a step that needs it accepted or in review (CR-182, CR-200). */
export function wrongStatus(reference: string, status: string, needs: "accepted" | "needs_review"): string {
  if (status === "declined") return `${reference} is declined; reopen it to ${needs === "accepted" ? "work on it" : "change the intake"}`;
  if (needs === "accepted") return `${reference} is reopened for corrections; accept it first`;
  return `${reference} is already accepted`;
}
