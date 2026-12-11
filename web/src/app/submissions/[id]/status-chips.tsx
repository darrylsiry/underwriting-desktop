import { money } from "@/lib/format";
import { whenDate } from "@/lib/time";
import type { Chip } from "@/lib/worksheet";

// UX-003: one look for the commercial / worksheet chip pair on the workbench and the renewal comparison.
// Emerald is done, indigo is a live commercial state, amber needs attention, slate is nothing yet.
const TONE: Record<Chip["tone"], string> = {
  done: "bg-emerald-50 text-emerald-700",   /* UX-033: tinted like every other pill */ action: "bg-indigo-50 text-indigo-700", attention: "bg-amber-50 text-amber-800", quiet: "bg-slate-100 text-slate-600",
};

export function StatusChips({ chips }: { chips: { commercial: Chip | null; worksheet: Chip | null } }) {
  return (
    <>
      {[chips.commercial, chips.worksheet].map((c) => c && (c.href
        ? <a key={c.label} href={c.href} className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium underline-offset-2 hover:underline ${TONE[c.tone]}`}>{c.label}</a>
        : <span key={c.label} className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${TONE[c.tone]}`}>{c.label}</span>
      ))}
    </>
  );
}

/**
 * UX-003: the worksheet no longer matches the latest issued quote. Names what changed and both
 * totals so the underwriter can choose between quoting the new terms and binding the quote as issued.
 * UX-093: `blocked` says why that quote can't be bound (expired, closed), so the notice offers one way forward.
 */
export function QuoteDriftNotice({ quote, changes, newTotal, blocked }: {
  quote: { quote_number: string; version: number; total: string | number }; changes: { label: string; from: string; to: string }[]; newTotal: string | number | null;
  blocked?: string | null;
}) {
  const v = `${quote.quote_number} v${quote.version}`;
  // UX-098: a correction to the name or address alone leaves the price where it was.
  const totals = newTotal === null ? `total ${money(quote.total)} → not rated yet`
    : money(newTotal) === money(quote.total) ? `total unchanged at ${money(quote.total)}` : `total ${money(quote.total)} → ${money(newTotal)}`;
  return (
    <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
      <span className="font-medium">The file differs from {v}:</span>{" "}
      {changes.map((c) => `${c.label} ${c.from} → ${c.to}`).join(" · ")}
      {" · "}{totals}.{" "}
      {blocked ? `${blocked}, so it can't be bound. Issue v${quote.version + 1} to quote the new terms.`
        : `Issue v${quote.version + 1} to quote the new terms, or bind v${quote.version} exactly as issued.`}
    </p>
  );
}

/** Why the latest quote can't be bound as it stands, in the drift notice's words (UX-093), or null when it can. */
export function unbindableReason(quote: { version: number; status: string; valid_until: string } | undefined, state: string | null): string | null {
  if (!quote) return null;
  if (quote.status === "not_taken") return `v${quote.version} was closed as not taken`;
  if (state === "expired") return `v${quote.version} expired on ${whenDate(quote.valid_until)}`;
  return null;
}
