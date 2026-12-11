"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { FIELD_DEFS, LossInputError, MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE, fieldLabel, fromInput, getPath, isEmpty, lossesFromForm, sameValue, setPath, type SubmissionData } from "@/lib/submission";
import { declineSubmission, reopenDeclined, reopenIntake } from "@/lib/file-closure";
import { acceptSubmission, confirmFields, getSubmission, missingForRating, receiveSubmission, saveReview } from "@/lib/submissions";
import { driftText, liveQuoteDrift } from "@/lib/quote-drift";
import { currentUser } from "@/lib/user";
import type { FormState } from "./[id]/action-form";

export type UploadState = { error?: string };

export async function uploadSubmission(_: UploadState, form: FormData): Promise<UploadState> {
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return { error: "Choose at least one document" };
  if (files.reduce((n, f) => n + f.size, 0) > MAX_UPLOAD_BYTES) return { error: UPLOAD_TOO_LARGE };
  let id: string;
  try {
    id = await receiveSubmission(files, await currentUser());
  } catch (err) {
    return { error: (err as Error).message };
  }
  revalidatePath("/submissions");
  redirect(`/submissions/${id}`);
}

function back(id: string, params: Record<string, string>): never {
  redirect(`/submissions/${id}?${new URLSearchParams(params)}`);
}

/**
 * Decline a file, with a reason (UX-068). The result names what else it ended (UX-095). A refusal goes back to the page
 * the decline came from (UX-083); a decline lands on the intake page, where Reopen is.
 */
export async function declineAction(id: string, from: "intake" | "workbench", form: FormData) {
  const sub = await getSubmission(id);
  if (!sub) back(id, { error: "Submission not found" });
  let also: string[];
  try {
    also = await declineSubmission(sub, { reason: String(form.get("reason") ?? ""), note: String(form.get("note") ?? "") }, await currentUser());
  } catch (err) {
    if (from === "workbench") redirect(`/submissions/${id}/workbench?${new URLSearchParams({ error: (err as Error).message })}`);
    back(id, { error: (err as Error).message });
  }
  revalidatePath("/submissions");
  revalidatePath("/");
  back(id, { msg: `${sub.reference} declined${also.length ? `; ${also.join("; ")}` : ""}.` });
}

/** Undo a decline: the file goes back where it was. */
export async function reopenDeclinedAction(id: string) {
  const sub = await getSubmission(id);
  if (!sub) back(id, { error: "Submission not found" });
  try {
    await reopenDeclined(sub, await currentUser());
  } catch (err) {
    back(id, { error: (err as Error).message });
  }
  revalidatePath("/submissions");
  revalidatePath("/");
  back(id, { msg: `${sub.reference} reopened` });
}

/** Reopen an accepted intake to correct it (UX-058). */
export async function reopenIntakeAction(id: string) {
  const sub = await getSubmission(id);
  if (!sub) back(id, { error: "Submission not found" });
  try {
    await reopenIntake(sub, await currentUser());
  } catch (err) {
    back(id, { error: (err as Error).message });
  }
  revalidatePath("/submissions");
  back(id, { msg: "Intake reopened. Correct the file and accept it again; issued quotes stay as sent, so reissue after correcting." });
}

/**
 * The intake review form (UX-001, UX-002). One form, two submit buttons: `intent=save` saves the
 * corrections; `intent=accept` saves them and then accepts the intake, so nothing typed is lost
 * to the wrong button. A rejected value comes back as state (message, field, what was typed)
 * instead of a redirect that would re-render the page from the database.
 */
export async function reviewAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = Object.fromEntries(
    [...form.entries()].filter(([k, v]) => k.includes(".") && typeof v === "string") as [string, string][],
  );
  const accept = form.get("intent") === "accept";
  // "Looks right" on a flagged value (UX-088): checked boxes only, and not for a value corrected in the same save.
  const confirming = Object.keys(values).filter((k) => k.startsWith("confirm.") && values[k] === "on").map((k) => k.slice("confirm.".length));
  // Validate every field first so the error names the input and nothing is half-saved.
  for (const def of FIELD_DEFS) {
    if (!(def.path in values)) continue;
    try {
      fromInput(def, values[def.path]);
    } catch (err) {
      return { error: (err as Error).message, field: def.path, values };
    }
  }
  const sub = await getSubmission(id);
  if (!sub) return { error: "Submission not found", values };
  try {
    lossesFromForm(sub.data.loss_history ?? [], values);   // UX-058: a bad amount names its row before anything is saved
  } catch (err) {
    if (err instanceof LossInputError) return { error: err.message, field: err.field, values };
    throw err;
  }
  if (accept) {
    // What the data will look like once saved: refuse before saving if rating still lacks something.
    const data = structuredClone(sub.data) as SubmissionData;
    for (const def of FIELD_DEFS) if (def.path in values) setPath(data, def.path, fromInput(def, values[def.path]));
    const missing = missingForRating(data);
    if (missing.length) return { error: `Fill in before accepting: ${missing.map(fieldLabel).join(", ")}`, field: missing[0], values };
    if (isEmpty(getPath(data, "applicant.name"))) return { error: "Fill in the named insured before accepting", field: "applicant.name", values };
  }
  let changed: number;
  let confirmed = 0;
  try {
    changed = await saveReview(id, values, await currentUser(), String(form.get("_fingerprint") ?? ""));
    const corrected = new Set(FIELD_DEFS.filter((d) => d.path in values).filter((d) => {
      try { return !sameValue(fromInput(d, values[d.path]), getPath(sub.data, d.path)); } catch { return false; }
    }).map((d) => d.path));
    confirmed = await confirmFields(id, confirming.filter((p) => !corrected.has(p)), await currentUser());
  } catch (err) {
    return { error: (err as Error).message, field: err instanceof LossInputError ? err.field : undefined, values };
  }
  const saved = [
    ...(changed ? [`Saved ${changed} correction${changed === 1 ? "" : "s"}`] : []),
    ...(confirmed ? [`${changed ? "c" : "C"}onfirmed ${confirmed} value${confirmed === 1 ? "" : "s"} as read`] : []),
  ].join("; ");
  if (accept) {
    try {
      await acceptSubmission(id, await currentUser());
    } catch (err) {
      // The corrections are saved; show the page as it now is with the reason.
      revalidatePath(`/submissions/${id}`);
      back(id, { error: (err as Error).message });
    }
    revalidatePath("/submissions");
    revalidatePath(`/submissions/${id}`);
    revalidatePath("/");
    // UX-097: a reopened file corrected after its quote went out says so here, not only on the workbench.
    const fresh = await getSubmission(id);
    const drift = fresh ? await liveQuoteDrift(fresh) : null;
    back(id, { msg: `${saved ? `${saved}. ` : ""}Intake accepted. ${drift ? `${driftText(drift)} Open the workbench to rate and issue v${drift.quote.version + 1}.` : "The submission is ready for underwriting."}` });
  }
  revalidatePath(`/submissions/${id}`);
  back(id, { msg: saved || "Nothing changed" });
}
