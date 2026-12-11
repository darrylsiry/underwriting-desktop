"use client";

import { useLiveValue } from "../action-form";

/** The class's name under the code, for the code as typed, not as saved (UX-091). */
export function ClassNameHint({ classes, saved }: { classes: [string, string][]; saved: string }) {
  const code = useLiveValue("class_code", saved).trim();
  if (!classes.length) return null;
  const name = new Map(classes).get(code);
  return <span className="text-[11px] text-slate-600">{name ?? (code ? "Not a rated class" : "")}</span>;
}
