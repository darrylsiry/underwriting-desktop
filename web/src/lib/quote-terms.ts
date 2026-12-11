// Quote terms that don't need the database: suggested subjectivities and dates.
// Pure module (type-only imports) so node:test can load it.
import { ROOFING_CLASSES, lossRunYears, type Flag } from "./referrals.ts";   // .ts so node:test can load this pure module too
import { feinKey, isIsoDate, type Loss, type SubmissionData, type Value } from "./submission.ts";
import { whenDate } from "./time.ts";
import type { RatingInputs } from "./worksheet";

export const QUOTE_VALID_DAYS = 30;

/** Conditions the broker must satisfy before binding, suggested from the file's gaps. */
export function suggestedSubjectivities(flags: Flag[], data: SubmissionData): string[] {
  const out = ["Signed and dated application"];
  const codes = new Set(flags.map((f) => f.code));
  if (codes.has("NO_LOSS_RUNS")) {
    const span = lossRunYears(data.applicant?.years_in_business);   // five years, or all of a younger business's years (CR-062)
    out.push(span === "5 years"
      ? "Five years of currently valued loss runs, satisfactory to the company"
      : `Currently valued loss runs for ${span}, satisfactory to the company`);
  }
  if (codes.has("CLASS_INFERRED")) out.push("Confirmation of operations and class code");
  if (codes.has("ASSUMED_INPUTS")) out.push("Confirmation of working height, subcontracted share and subcontractor certificates");
  if (codes.has("UNINSURED_SUBS") || codes.has("HEAVY_SUBCONTRACTING")) {
    out.push("Sample subcontract showing hold-harmless and additional insured requirements");
  }
  if (codes.has("NY_LABOR_LAW")) out.push("Executed contractual risk transfer for all NY projects (Labor Law 240/241)");
  if (codes.has("LARGE_OPEN_CLAIM") || codes.has("OPEN_CLAIMS_NO_DETAIL")) out.push("Current adjuster's status report on open claims");
  // CR-206: "Applied for" or "N/A" is no FEIN, so the broker is asked for one.
  const missing = (["street", "zip", "fein"] as const).filter((k) => (k === "fein" ? !feinKey(data.applicant?.fein) : !String(data.applicant?.[k] ?? "").trim()));
  if (missing.length) out.push(`Complete named insured details (${missing.join(", ").replace("fein", "FEIN")})`);
  return out;
}

/** The suggestions for a new quote on this kind of file: a renewal asks for its renewal application instead. */
export function suggestedFor(kind: "new" | "renewal", flags: Flag[], data: SubmissionData): string[] {
  const out = suggestedSubjectivities(flags, data);
  return kind === "renewal" ? ["Signed renewal application or no-change confirmation", ...out.slice(1)] : out;
}

/**
 * A revised quote's subjectivities (UX-094): the last version's lines as the underwriter left them, plus what today's
 * facts suggest that the facts frozen on that version didn't. A line removed on purpose isn't new, so it stays removed.
 */
export function revisedSubjectivities(last: string[], now: string[], then: string[]): { lines: string[]; added: string[] } {
  const added = now.filter((s) => !then.includes(s) && !last.includes(s));
  return { lines: [...last, ...added], added };
}

type TrailEvent = { action: string; occurred_at: Date; before: unknown };

/** The intake as it stood when a quote was issued: each correction made since is undone from its audit row (UX-094). */
export function dataAtIssue(data: SubmissionData, trail: TrailEvent[], issuedAt: Date): SubmissionData {
  const then = structuredClone(data);
  const undone = new Set<string>();
  // Oldest first: the first correction after the quote holds, as its before, the value the quote saw.
  const since = trail.filter((e) => e.occurred_at > issuedAt && !!e.before && typeof e.before === "object").sort((a, b) => +a.occurred_at - +b.occurred_at);
  for (const e of since) {
    for (const [path, value] of Object.entries(e.before as object)) {
      if (undone.has(path)) continue;
      if (e.action === "submission.field_corrected" && path.includes(".")) {
        const [section, name] = path.split(".");
        then[section] = { ...(then[section] as Record<string, Value> | undefined), [name]: value as Value };
        undone.add(path);
      } else if (e.action === "submission.losses_corrected" && path === "loss_history") {
        then.loss_history = value as Loss[];
        undone.add(path);
      }
    }
  }
  return then;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function addYears(isoDate: string, years: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const month = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() + years);
  if (d.getUTCMonth() !== month) d.setUTCDate(0);   // CR-252: Feb 29 + 1 year is Feb 28, not Mar 1 (a 366-day term)
  return d.toISOString().slice(0, 10);
}

/**
 * The policy period from a quote form, or an error starting with the field's name (the forms put it
 * under that input). Rating has no term input and nothing pro-rates, so a quote's premium is for
 * twelve months and the period must be one year (CR-113). Runs before anything is rated (CR-019).
 */
export function quotePeriod(form: { effective_date: string; expiration_date: string }): { effective: string; expiration: string } {
  const effective = form.effective_date.trim();
  if (!isIsoDate(effective)) throw new Error("Effective date: use YYYY-MM-DD");
  const oneYear = addYears(effective, 1);
  const expiration = form.expiration_date.trim() || oneYear;
  if (!isIsoDate(expiration)) throw new Error("Expiration: use YYYY-MM-DD");
  if (expiration !== oneYear) throw new Error(`Expiration must be ${whenDate(oneYear)}: policies are written for one year from the effective date`);
  return { effective, expiration };
}

/** The limits a quote prints. All of them come from the worksheet: the underwriter sees and rates these, not the broker's request (CR-024). */
export function quoteLimits(inputs: Pick<RatingInputs, "occurrence_limit" | "aggregate_limit">): { label: string; amount: number }[] {
  return [
    { label: "Each occurrence", amount: inputs.occurrence_limit },
    { label: "General aggregate", amount: inputs.aggregate_limit },
    { label: "Products-completed operations aggregate", amount: inputs.aggregate_limit },
  ];
}

/** Who the producer is, by name. Stored beside the display lines, which drop blanks and so can't be read by position (CR-125). */
export type ProducerFields = { agency: string; contact: string; email: string; phone: string };

export function producerFields(p: Record<string, unknown>): ProducerFields {
  const text = (v: unknown) => String(v ?? "").trim();
  return { agency: text(p.agency), contact: text(p.contact), email: text(p.email), phone: text(p.phone) };
}

/** The producer block as a PDF prints it. */
export function producerLines(f: ProducerFields): string[] {
  return [f.agency, f.contact, f.email, f.phone].filter(Boolean);   // CR-118: one line each, so a long email can't push the phone off the page
}

/** The named producer on a frozen quote or expiring policy. Rows from before CR-125 have only the display lines, read by position. */
export function producerOf(t: { producer?: string[]; producer_fields?: ProducerFields }): ProducerFields {
  return t.producer_fields ?? { agency: t.producer?.[0] ?? "", contact: t.producer?.[1] ?? "", email: "", phone: "" };
}

export function parseSubjectivities(text: string): string[] {
  // Strip list markers ("1.", "2)", "-", "•") but not a leading number like "5 years".
  return text.split("\n").map((s) => s.trim().replace(/^(?:[-•*]|\d+[.)])\s+/, "").trim()).filter(Boolean);
}

/** Forms and endorsements listed on the quote (illustrative form names). */
export function formsFor(inputs: Pick<RatingInputs, "states" | "subcontracted_pct" | "residential_pct" | "class_code">): string[] {
  const forms = [
    "Commercial General Liability Coverage Form (occurrence)",
    "Classification Limitation Endorsement",
    "Total Pollution Exclusion",
    "Earth Movement / Subsidence Exclusion",
  ];
  if (inputs.subcontracted_pct > 0) forms.push("Independent Contractors Conditions (subcontractors must carry equal limits and name the insured)");
  if (inputs.residential_pct > 0) forms.push("Residential Construction Limitation (no new tract or condominium construction)");
  if (inputs.states.includes("NY")) forms.push("Action Over / Labor Law Exclusion (New York)");
  if (ROOFING_CLASSES.includes(inputs.class_code)) forms.push("Roofing Operations Endorsement (no hot tar or torch-down work)");
  return forms;
}

/** The insured's mailing address as a quote prints it. */
export function insuredAddressLines(a: Record<string, unknown>): string[] {
  return [String(a.street ?? ""), [a.city, a.state].filter(Boolean).join(", ") + (a.zip ? ` ${a.zip}` : "")].filter((l) => l.trim());
}

type Quoted = { insured_name: string; terms: { insured_address: string[]; producer: string[] } };

/**
 * What a quote froze about the insured and producer, against the file now. They come from the intake at issue,
 * so any difference is a correction made since, which the quote and a binder bound from it would not show (UX-081).
 */
export function quotedFactChanges(quoted: Quoted, sub: { applicant_name: string; data: SubmissionData }): { label: string; from: string; to: string }[] {
  const now = {
    name: sub.applicant_name,
    address: insuredAddressLines(sub.data.applicant ?? {}).join(", "),
    producer: producerLines(producerFields(sub.data.producer ?? {})).join(", "),
  };
  const then = { name: quoted.insured_name, address: quoted.terms.insured_address.join(", "), producer: quoted.terms.producer.join(", ") };
  const labels = { name: "Named insured", address: "Mailing address", producer: "Producer" } as const;
  return (Object.keys(labels) as (keyof typeof labels)[]).filter((k) => then[k] !== now[k]).map((k) => ({ label: labels[k], from: then[k] || "none", to: now[k] || "none" }));
}

/**
 * The date a quote form starts from: the latest quote's, unless the intake's effective date was corrected
 * after that quote was issued, when the correction wins (CR-181).
 */
export function quoteFormEffective(
  latest: { effective_date: string; issued_at: Date } | undefined, intakeDate: string,
  trail: { action: string; occurred_at: Date; before: unknown }[],
): string {
  if (!latest) return intakeDate;
  const correctedSince = trail.some((e) => e.action === "submission.field_corrected" && e.occurred_at > latest.issued_at
    && !!e.before && typeof e.before === "object" && "policy.effective_date" in e.before);
  return correctedSince && intakeDate ? intakeDate : latest.effective_date;
}
