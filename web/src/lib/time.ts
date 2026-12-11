/**
 * One display time zone for every on-screen timestamp (UX-006). Audit, history,
 * lists and the accounting page all format through here so the same event shows
 * the same wall-clock time, with the zone named, wherever it appears.
 */
import { glDate } from "./gl-journal.ts";

const DEFAULT_TIME_ZONE = "America/New_York";

/**
 * `name` as a zone every layer takes, or the default with a logged error, so a typo in DISPLAY_TZ
 * can't take every page down (CR-094). Not an offset like `+05:30`: Intl takes one, but Postgres
 * reads its sign the other way round and the rating service refuses it.
 */
export function resolveTimeZone(name: string | undefined): string {
  if (!name) return DEFAULT_TIME_ZONE;
  try {
    if (/^[A-Za-z]/.test(name)) return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    // Not a zone: said below.
  }
  console.error(`DISPLAY_TZ "${name}" is not a time zone; showing times in ${DEFAULT_TIME_ZONE}`);
  return DEFAULT_TIME_ZONE;
}

export const DISPLAY_TIME_ZONE = resolveTimeZone(process.env.DISPLAY_TZ);

/**
 * "Today" for the desk, quote validity, bind and the renewal window: the date in the books' time
 * zone, so an evening bind on Dec 31 Eastern is still Dec 31 and agrees with Accounting (CR-035).
 * `now` lets back-dated work (seeded history) and tests ask about another instant.
 */
export const todayIso = (now: Date = new Date()) => glDate(now);

/**
 * A real calendar date as `YYYY-MM-DD`. The round trip refuses `2026-02-30`, which Date.parse lets
 * through and Postgres then fails on with a 500 (CR-068). Year 0000 is refused too: Postgres has none.
 */
export function isIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith("0000")) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** `Oct 31, 2026, 11:30 PM EDT` */
export const when = (d: Date | string) =>
  // Component options, not dateStyle/timeStyle: V8 rejects those together with timeZoneName ("Invalid option : option").
  new Date(d).toLocaleString("en-US", {
    timeZone: DISPLAY_TIME_ZONE, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });

/**
 * `Oct 31, 2026` — the one on-screen date format (UX-025). Accepts `YYYY-MM-DD`, or a timestamp as a Date or an ISO
 * string, which shows on the app's date (todayIso), never its UTC date: a decline at 8:30 PM is that day's (CR-193).
 */
export const whenDate = (d: Date | string) => {
  const at = new Date(d);
  const day = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : Number.isNaN(at.getTime()) ? null : todayIso(at);
  return (day ? new Date(`${day}T12:00:00Z`) : at).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "medium" });
};

/**
 * `Oct 31, 10:13 PM`: a compact timestamp for dense tables, in the display zone, with the year
 * only when it isn't this year (`Dec 31, 2025, 10:13 PM`). Give the cell `when()` as a title so
 * the full time and its zone are a hover away.
 */
export const whenShort = (d: Date | string, now: Date = new Date()) => {
  const date = new Date(d);
  const year = (x: Date) => x.toLocaleString("en-US", { timeZone: DISPLAY_TIME_ZONE, year: "numeric" });
  return date.toLocaleString("en-US", {
    timeZone: DISPLAY_TIME_ZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    ...(year(date) === year(now) ? {} : { year: "numeric" as const }),
  });
};

/** ISO value for `<time dateTime>`. */
export const iso = (d: Date | string) => new Date(d).toISOString();
