// What a file's live quote no longer says (UX-097), and what a revised quote should add (UX-094). Server-side: reads the
// quote and the worksheet; the comparisons themselves are the pure ones in renewal-compare and quote-terms.
import { quoteState } from "./bind-rules";
import type { Flag } from "./referrals";
import { getQuote, quotesForSubmission, type QuoteDetail } from "./quotes";
import { dataAtIssue, revisedSubjectivities, suggestedFor } from "./quote-terms";
import { quoteDrift } from "./renewal-compare";
import type { SubmissionRow } from "./submissions";
import { todayIso } from "./time";
import { boundFlags, getWorksheet, type WorksheetRow } from "./worksheets";

/**
 * The subjectivities a quote form starts from. The first quote takes the suggestions; a revision keeps the last version's
 * lines and adds what the file's facts now suggest that the facts frozen on that version didn't (UX-094).
 */
export function quoteFormSubjectivities(
  sub: SubmissionRow, ws: WorksheetRow, flags: Flag[], latest: QuoteDetail | null,
  trail: { action: string; occurred_at: Date; before: unknown }[],
): { lines: string[]; added: string[] } {
  const now = suggestedFor(sub.kind, flags, sub.data);
  if (!latest) return { lines: now, added: [] };
  const then = { ...sub, data: dataAtIssue(sub.data, trail, latest.issued_at) };
  return revisedSubjectivities(latest.subjectivities, now, suggestedFor(sub.kind, boundFlags(then, ws, latest), then.data));
}

/** The file's live quote and what about the file has moved on from it since it was issued, or null when it still matches (UX-097). */
export async function liveQuoteDrift(sub: SubmissionRow, quote?: QuoteDetail | null): Promise<{ quote: QuoteDetail; drift: { label: string }[] } | null> {
  const latest = quote ?? (await quotesForSubmission(sub.id))[0];
  if (!latest || quoteState(latest, todayIso()) !== "issued") return null;
  const [full, ws] = await Promise.all([quote ?? getQuote(latest.id), getWorksheet(sub.id)]);
  if (!full || !ws) return null;
  const { drift } = quoteDrift(full, ws, sub);
  return drift.length ? { quote: full, drift } : null;
}

/** `Q-2026-0009 v1 no longer matches the file: Named insured, Gross receipts.` */
export const driftText = (d: { quote: { quote_number: string; version: number }; drift: { label: string }[] }) =>
  `${d.quote.quote_number} v${d.quote.version} no longer matches the file: ${[...new Set(d.drift.map((c) => c.label))].join(", ")}.`;
