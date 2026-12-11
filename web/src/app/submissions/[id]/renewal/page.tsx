import { closureText } from "@/lib/file-closure";
import { auditTrail } from "@/lib/audit";
import { quoteFormEffective } from "@/lib/quote-terms";
import { Flash } from "@/components/flash";
import { todayIso } from "@/lib/time";
import { quoteState } from "@/lib/bind-rules";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { SubmitButton } from "@/components/submit-button";
import { Pill, RowLink, Section, money, when, whenDate } from "@/components/ui";
import { policiesForSubmission } from "@/lib/policies";
import { addYears, producerOf } from "@/lib/quote-terms";
import { quoteFormSubjectivities } from "@/lib/quote-drift";
import { getQuote, quotesForSubmission } from "@/lib/quotes";
import { changeSummary, compareRenewal, coverageGapNote, quoteDrift, pctText, signed, type Comparison, type Side } from "@/lib/renewal-compare";
import { factorText } from "@/lib/format";
import { expiringOf } from "@/lib/renewals";
import { getSubmission } from "@/lib/submissions";
import { currentUser } from "@/lib/user";
import { worksheetChips } from "@/lib/worksheet";
import { activeRateVersion, openWorksheet, readiness } from "@/lib/worksheets";
import { IssueQuoteForm } from "../issue-quote-form";
import { QuoteDriftNotice, StatusChips, unbindableReason } from "../status-chips";
import { issueQuoteAction } from "../workbench/actions";
import { reRateAction } from "./actions";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; error?: string }> };

const CAUSE: Record<string, { label: string; style: string }> = {
  terms: { label: "terms", style: "bg-sky-50 text-sky-700" },
  rates: { label: "rates", style: "bg-amber-50 text-amber-800" },
  both: { label: "terms + rates", style: "bg-violet-50 text-violet-700" },
};

// UX-010: the tab names the file.
export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const sub = await getSubmission((await params).id);
  return { title: sub ? `${sub.reference} · Renewal comparison` : "Renewal comparison" };
}

/** Side-by-side: the expiring policy and the renewing terms, with the rate comparison and the premium bridge. */
export default async function RenewalPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { msg, error } = await searchParams;
  const sub = await getSubmission(id);
  if (!sub) notFound();
  const exp = expiringOf(sub);
  if (!exp) {
    return (
      <main className="mx-auto max-w-3xl p-8">
        <h1 className="mb-4 text-2xl font-semibold">Renewal · {sub.applicant_name}</h1>
        <p className="rounded bg-amber-50 px-4 py-3 text-amber-800">
          {sub.reference} is new business, not a renewal. <Link href={`/submissions/${id}/workbench`} className="underline">Open its workbench</Link>.
        </p>
      </main>
    );
  }
  // As the workbench does: a declined renewal or one back in intake review has nothing to compare yet (CR-184, UX-080).
  if (sub.status !== "accepted") {
    return (
      <main className="mx-auto max-w-3xl p-8">
        <h1 className="mb-4 text-2xl font-semibold">Renewal · {sub.applicant_name}</h1>
        <p className="rounded bg-slate-100 px-4 py-3 text-slate-800">
          {sub.reference}: {sub.status === "declined" && sub.decline ? `${closureText("Declined", sub.decline)}.` : "this renewal is back in intake review."}{" "}
          <Link href={`/submissions/${id}`} className="underline">Open its intake page</Link> to continue.
        </p>
      </main>
    );
  }
  const ws = await openWorksheet(sub, await currentUser());
  const { flags, openReferrals, rated, ready, staleRates } = readiness(sub, ws, await activeRateVersion());
  const [quotes, policies] = await Promise.all([quotesForSubmission(id), policiesForSubmission(id)]);
  const latest = quotes[0];
  const policy = policies[0];
  const trail = await auditTrail("submission", id);
  const effective = quoteFormEffective(latest, String(sub.data.policy?.effective_date ?? exp.expiration_date), trail);   // CR-181
  const expiration = addYears(effective, 1);   // CR-222: the period the form will issue, not the last quote's
  const gap = coverageGapNote(exp.expiration_date, effective);
  const expiringHref = exp.source === "book" ? `/policies/book/${exp.policy_id}` : `/policies/${exp.policy_id}`;

  const expiringSide: Side = { inputs: exp.rating_inputs, schedule: exp.schedule, rating: exp.rating, effective_date: exp.effective_date, expiration_date: exp.expiration_date };
  // CR-100: once bound, the comparison is the one frozen on the bound quote, not whatever the worksheet last rated.
  const boundQuote = policy ? await getQuote(policy.quote_id) : null;
  const rating = boundQuote?.rating ?? ws.last_rating;
  const comparison: Comparison | null = boundQuote?.renewal_summary ?? (ws.last_rating
    ? compareRenewal(expiringSide, { inputs: ws.rating_inputs, schedule: ws.schedule, rating: ws.last_rating, effective_date: effective, expiration_date: expiration }, ws.bridge_rating)
    : null);
  const b = comparison?.bridge;

  // UX-003: the same chip pair and drift notice as the workbench, so the two pages agree about one file.
  const latestFull = latest && !policy ? await getQuote(latest.id) : null;
  const { quoteCurrent, drift } = quoteDrift(latestFull, ws, sub);
  const subjectivities = quoteFormSubjectivities(sub, ws, flags, latestFull, trail);   // UX-094
  const blocked = unbindableReason(latest, latest ? quoteState(latest, todayIso()) : null);   // UX-093
  // CR-186: only a quote still on offer can be bound; an expired or closed one gets a new version instead.
  const bindable = !!latest && quoteState(latest, todayIso()) === "issued";
  const chips = worksheetChips({
    policyNumber: policy?.policy_number, quote: latest ? { number: latest.quote_number, version: latest.version, state: quoteState(latest, todayIso()) } : null, quoteCurrent,
    hasRating: !!ws.last_rating, rated, ready, openReferrals: openReferrals.length,
  });

  return (
    <main className="mx-auto max-w-7xl p-8">
      <RowLink href={expiringHref}>← Expiring policy {exp.policy_number}</RowLink>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Renewal · {sub.applicant_name}</h1>
        <span className="font-mono text-sm text-slate-500">{sub.reference}</span>
        <StatusChips chips={chips} />
      </div>
      <p className="mt-1 text-sm text-slate-500">
        Expiring {exp.policy_number} ({whenDate(exp.effective_date)} → {whenDate(exp.expiration_date)}, {money(exp.premium)} on rates {exp.rate_version})
        {" · "}<RowLink href={`/submissions/${id}/workbench`}>{policy ? "Workbench →" : <>Adjust &amp; re-rate on the workbench →</>}</RowLink>
        {" · "}<RowLink href={`/audit?submission=${id}`}>case history</RowLink>
      </p>
      {gap && <p className="mt-1 text-sm text-amber-800">{gap}</p>}

      <Flash msg={msg} error={error} />
      {!rating && <p className="mt-4 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">The renewing terms haven&apos;t been rated yet. Rate them to see the comparison.</p>}
      {ws.last_rating && !rated && !policy && (
        <p className="mt-4 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {staleRates ? `Rates changed since this rating (${staleRates.from} → ${staleRates.to}).` : "Inputs changed since this rating."} Re-rate to refresh the comparison.
        </p>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          {comparison && b && (
            <Section title="Rate comparison">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr><th scope="col" className="px-4 py-2 font-medium"><span className="sr-only">Line</span></th><th scope="col" className="px-4 py-2 text-right font-medium">Expiring</th><th scope="col" className="px-4 py-2 text-right font-medium">Renewing</th><th scope="col" className="px-4 py-2 text-right font-medium">Change</th></tr>
                </thead>
                <tbody>
                  {comparison.money.map((r) => (
                    <tr key={r.label} className={`border-t border-slate-100 ${r.label === "Total" ? "font-semibold" : ""}`}>
                      <td className="px-4 py-1.5">{r.label}</td>
                      <td className="px-4 py-1.5 text-right tabular-nums">{money(r.expiring)}</td>
                      <td className="px-4 py-1.5 text-right tabular-nums">{money(r.renewing)}</td>
                      <td className={`px-4 py-1.5 text-right tabular-nums ${r.change > 0 ? "text-rose-700" : r.change < 0 ? "text-emerald-700" : "text-slate-500"}`}>{signed(r.change)} {r.pct !== null && <span className="text-xs">({pctText(r.pct)})</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-slate-100 p-4 text-sm">
                <p className="font-medium">Premium {changeSummary(b)}</p>
                {b.termsImpact !== null && b.ratesImpact !== null ? (
                  <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                    <dt className="text-slate-500">Expiring premium (rates {b.rateVersionFrom})</dt><dd className="text-right tabular-nums">{money(b.expiringPremium)}</dd>
                    <dt className="text-slate-500">Changes to terms, exposure and schedule</dt><dd className="text-right tabular-nums">{signed(b.termsImpact)}</dd>
                    <dt className="text-slate-500">Changes to rates ({b.rateVersionFrom} → {b.rateVersionTo})</dt><dd className="text-right tabular-nums">{signed(b.ratesImpact)}</dd>
                    <dt className="font-medium">Renewing premium (rates {b.rateVersionTo})</dt><dd className="text-right font-semibold tabular-nums">{money(b.renewingPremium)}</dd>
                  </dl>
                ) : (
                  <p className="mt-1 text-xs text-slate-500">Rate version {b.rateVersionFrom} couldn&apos;t be rated on, so the change can&apos;t be split between terms and rates.</p>
                )}
              </div>
            </Section>
          )}

          <Section title="Terms · expiring vs renewing">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr><th scope="col" className="px-4 py-2 font-medium">Variable</th><th scope="col" className="px-4 py-2 text-right font-medium">Expiring</th><th scope="col" className="px-4 py-2 text-right font-medium">Renewing</th></tr>
              </thead>
              <tbody>
                {(comparison?.terms ?? []).map((t) => (
                  <tr key={t.key} className={`border-t border-slate-100 ${t.changed && t.key !== "period" ? "bg-amber-50/60" : ""}`}>
                    <td className="px-4 py-1.5 text-slate-700">{t.label}{t.changed && t.key !== "period" && <span className="ml-2 rounded bg-amber-100 px-1 text-[10px] text-amber-800">changed</span>}</td>
                    <td className="px-4 py-1.5 text-right tabular-nums text-slate-500">{t.expiring}</td>
                    <td className={`px-4 py-1.5 text-right tabular-nums ${t.changed ? "font-medium" : ""}`}>{t.renewing}</td>
                  </tr>
                ))}
                {!comparison && <tr><td colSpan={3} className="px-4 py-6 text-center text-slate-500">Rate the renewing terms to compare them.</td></tr>}
              </tbody>
            </table>
          </Section>

          {comparison && (
            <Section title={`Rating factors · ${exp.rate_version} vs ${rating!.rate_version}`}>
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500">
                  <tr><th scope="col" className="px-4 py-2 font-medium">Step</th><th scope="col" className="px-4 py-2 font-medium">Expiring</th><th scope="col" className="px-4 py-2 font-medium">Renewing</th><th scope="col" className="px-4 py-2 font-medium">Moved by</th></tr>
                </thead>
                <tbody>
                  {comparison.factors.map((f) => (
                    <tr key={f.step} className={`border-t border-slate-100 align-top ${f.changed ? "bg-amber-50/60" : ""}`}>
                      <td className="px-4 py-1.5 font-medium">{f.step}</td>
                      {[f.expiring, f.renewing].map((l, i) => (
                        <td key={i} className="px-4 py-1.5">
                          {l ? (
                            <>
                              <span className="text-slate-600">{l.detail}</span>
                              <span className="ml-2 whitespace-nowrap tabular-nums">{l.factor !== null ? `× ${factorText(l.factor)}` : ""} → {money(l.premium)}</span>
                            </>
                          ) : <span className="text-slate-500">—</span>}
                        </td>
                      ))}
                      <td className="px-4 py-1.5">{f.cause && <span className={`rounded px-1.5 py-0.5 ${CAUSE[f.cause].style}`}>{CAUSE[f.cause].label}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}
        </div>

        <aside className="space-y-6">
          {/* CR-100: nothing to re-rate once the renewal is bound. */}
          {!policy && (
            <Section title="Rate">
              <div className="space-y-3 p-4 text-sm">
                <form action={reRateAction.bind(null, id)}>
                  {/* UX-009 "Re-rating…"; UX-024 it comes back to this comparison. */}
                  <SubmitButton pending="Re-rating…" className="w-full rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500">Re-rate</SubmitButton>
                  <p className="mt-1 text-xs text-slate-500">Rates the renewing terms as saved on current rates and refreshes this comparison.</p>
                </form>
                <Link href={`/submissions/${id}/workbench`} className="block rounded-md border border-slate-300 px-4 py-2 text-center text-sm hover:bg-slate-50">Adjust terms on the workbench →</Link>
              </div>
            </Section>
          )}

          <Section title={policy ? "Renewed" : "Renewal quote"}>
            <div className="space-y-4 p-4 text-sm">
              {policy && (
                <p className="rounded bg-emerald-50 px-3 py-2 text-emerald-800">
                  Bound as <RowLink href={`/policies/${policy.id}`}>{policy.policy_number}</RowLink> · {money(policy.total)} · by {policy.bound_by}
                </p>
              )}
              {quotes.length > 0 && (
                <ul className="space-y-1">
                  {quotes.map((q) => (
                    <Fragment key={q.id}>
                      {/* UX-013: quote numbers look like the links they are; superseded rows are quiet, not faint. */}
                      <li className={`flex items-center gap-2 ${q.status === "superseded" ? "text-slate-500" : ""}`}>
                        <Link href={`/quotes/${q.id}`} className="font-mono text-xs text-indigo-600 hover:underline">{q.quote_number} v{q.version}</Link>
                        <Pill status={quoteState(q, todayIso())} />{/* UX-054 */}
                        <span className="ml-auto tabular-nums">{money(q.total)}</span>
                      </li>
                      <li className="flex gap-3 pl-1 text-xs">
                        <a href={`/quotes/${q.id}/pdf`} target="_blank" className="text-indigo-600 hover:underline">Quote PDF</a>
                        {q.has_memo && <a href={`/quotes/${q.id}/memo`} target="_blank" className="text-indigo-600 hover:underline">Renewal memo PDF</a>}
                        <span className="text-slate-500">issued {when(q.issued_at)}</span>
                      </li>
                    </Fragment>
                  ))}
                </ul>
              )}
              {drift.length > 0 && latest && <QuoteDriftNotice quote={latest} changes={drift} newTotal={rated && ws.last_rating ? ws.last_rating.total : null} blocked={blocked} />}
              {/* UX-042: with a current quote out, the likely next step is to bind; revising stays one click away (the workbench's pattern). */}
              {!policy && ready && latest && quoteCurrent && bindable ? (
                <>
                  <Link href={`/submissions/${id}/workbench`} className="block rounded-md bg-emerald-700 px-4 py-2 text-center text-sm font-medium text-white hover:bg-emerald-600">
                    Bind {latest.quote_number} v{latest.version} on the workbench →
                  </Link>
                  <details>
                    <summary className="cursor-pointer text-xs text-indigo-600">Revise renewal quote (v{latest.version + 1})</summary>
                    <div className="mt-3">
                      <IssueQuoteForm action={issueQuoteAction.bind(null, id)} effective={effective} today={todayIso()} subjectivities={subjectivities.lines} added={subjectivities.added} version={latest.version + 1} ratingId={ws.last_rating?.rating_id}
                        label={`Issue revised renewal quote (v${latest.version + 1})`} primary={false} />
                    </div>
                  </details>
                </>
              ) : !policy && (ready ? (
                <IssueQuoteForm action={issueQuoteAction.bind(null, id)} effective={effective} today={todayIso()} subjectivities={subjectivities.lines} added={latest ? subjectivities.added : []} version={latest ? latest.version + 1 : 1} ratingId={ws.last_rating?.rating_id}
                  label={latest ? `Issue revised renewal quote (v${latest.version + 1})` : `Issue renewal quote · ${money(ws.last_rating!.total)}`} />
              ) : (
                <p className="text-slate-500">
                  {/* UX-091: the referrals are a click away. */}
                  {!rated ? "Rate the renewing terms to quote." : <><RowLink href={`/submissions/${id}/workbench#referrals`}>Clear {openReferrals.length} open referral{openReferrals.length === 1 ? "" : "s"} on the workbench</RowLink> to quote.</>}
                </p>
              ))}
              {latest && !policy && bindable && !(ready && quoteCurrent) && <p className="text-xs text-slate-500">Bind from the <RowLink href={`/submissions/${id}/workbench`}>workbench</RowLink> once the broker confirms.</p>}
            </div>
          </Section>

          <Section title="Expiring policy">
            <dl className="grid grid-cols-2 gap-y-1 p-4 text-sm">
              <dt className="text-slate-500">Policy</dt><dd className="text-right"><RowLink href={expiringHref}>{exp.policy_number}</RowLink></dd>
              <dt className="text-slate-500">Source</dt><dd className="text-right">{exp.source === "book" ? "prior system" : "UW Desktop"}</dd>
              <dt className="text-slate-500">Producer</dt><dd className="text-right">{producerOf(exp).agency}</dd>
              <dt className="text-slate-500">Losses (5 yr)</dt><dd className="text-right tabular-nums">{exp.losses.claims} claims · {money(exp.losses.incurred)}{exp.losses.open_claims ? ` · ${exp.losses.open_claims} open` : ""}</dd>
            </dl>
          </Section>
        </aside>
      </div>
    </main>
  );
}

