"use client";

import { useState } from "react";
import { PERIOD_PRESETS, PRESET_LABEL, type PeriodPreset } from "@/lib/gl-journal";

// CR-199: the period and the custom dates as one control. Typing a date switches the period to Custom
// range, and choosing another period clears the dates, so the form never sends dates its period would
// drop. The page fills the dates only for a custom range.

const FIELD = "rounded border border-slate-300 px-2 py-1 text-sm text-slate-900";

export function PeriodFields({ preset, from, to }: { preset: PeriodPreset; from: string; to: string }) {
  const [period, setPeriod] = useState<string>(preset);
  const [dates, setDates] = useState({ from, to });
  const pickPeriod = (value: string) => {
    setPeriod(value);
    if (value !== "custom") setDates({ from: "", to: "" });
  };
  const typeDate = (key: "from" | "to", value: string) => {
    setDates((d) => ({ ...d, [key]: value }));
    if (value) setPeriod("custom");
  };
  return (
    <>
      <label className="flex flex-col gap-1 text-xs text-slate-500">Period
        <select name="period" value={period} onChange={(e) => pickPeriod(e.target.value)} className={FIELD}>
          {PERIOD_PRESETS.map((k) => <option key={k} value={k}>{PRESET_LABEL[k]}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-500">From (custom)
        <input type="date" name="from" value={dates.from} onChange={(e) => typeDate("from", e.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-500">To (custom)
        <input type="date" name="to" value={dates.to} onChange={(e) => typeDate("to", e.target.value)} className={FIELD} />
      </label>
    </>
  );
}
