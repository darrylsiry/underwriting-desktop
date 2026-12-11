// What the inbox's extract route does, apart from Next's request plumbing so node:test can drive it (CR-212, CR-229).
import { AlreadyPickedUp } from "../../../lib/inbox-files.ts";
import { ServiceError, describeServiceError, errorDetailOf } from "../../../lib/service-errors.ts";
import type { Extraction } from "../../../lib/submission";

/** A message already written for the reader. `final`: trying again can only fail the same way. */
export class Told extends Error {
  final: boolean;
  constructor(message: string, final = false) {
    super(message);
    this.final = final;
  }
}

export type PickupDeps = {
  /** Folders still waiting in the drop folder. */
  waiting: () => Promise<{ folder: string }[]>;
  files: (folder: string) => File[];
  /** The files posted to the ingestion service's /extract/stream. */
  extract: (files: File[]) => Promise<Response>;
  store: (files: File[], extraction: Extraction, actor: string, folder: string) => Promise<{ id: string; reference: string }>;
  /** The ingestion service's host, for the activity log. */
  service: string;
};

export type Send = (event: Record<string, unknown>, t?: number) => void;

/**
 * Extract one drop-folder submission, relaying the ingestion service's events (steps, fields, losses, Claude's
 * reasoning) to `send` as they arrive; then store it. Ends with one `stored` or one `error` event, and returns
 * what was stored, or null.
 */
export async function pickUp(folder: string, actor: string, send: Send, deps: PickupDeps, started = Date.now()): Promise<{ id: string; reference: string } | null> {
  let stored: { id: string; reference: string };
  try {
    // Checked first so a second click or stale tab doesn't spend a Claude call; the unique index is the backstop.
    if (!(await deps.waiting()).some((f) => f.folder === folder)) {
      throw new Told(`${folder} was already picked up or is no longer in the inbox. Refresh the page.`, true);
    }
    let files: File[];
    try {
      files = deps.files(folder);
    } catch (err) {
      // CR-229: a folder too large, emptied or gone is the folder's problem, and retrying won't change it.
      throw new Told(`${(err as Error).message}. Nothing was sent or saved.`, true);
    }
    send({ type: "step", stage: "pickup", message: `${actor} picked up ${folder} from the broker drop folder (${files.length} document(s))` });
    send({ type: "step", stage: "send", message: `Sending to the ingestion service (${deps.service})` });

    const res = await deps.extract(files);
    if (!res.ok) throw new Told(describeServiceError(new ServiceError(res.status, errorDetailOf(await res.text())), "document reader"));
    if (!res.body) throw new Told(describeServiceError(new ServiceError(502), "document reader"));
    const offset = (Date.now() - started) / 1000;

    // CR-212: `claude_error` isn't on Extraction in lib/submission.ts yet; the ingestion service sends it.
    let extraction: (Extraction & { claude_error?: string | null }) | null = null;
    let buffer = "";
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === "result") extraction = event.result;
        else if (event.type === "error") throw new Told(event.message);
        else send(event, offset + (event.t ?? 0));
      }
    }
    if (!extraction) throw new Told("The document reader stopped before it finished. Nothing was saved; try again.");
    // CR-212: what only Claude could read is missing, so storing this would use up the folder on a half-read file.
    if (extraction.claude_error) {
      throw new Told(`Claude couldn't read the documents (${extraction.claude_error}). Nothing was saved, and ${folder} stays in the inbox; try again.`);
    }

    try {
      stored = await deps.store(files, extraction, actor, folder);
    } catch (err) {
      // CR-229: the read went fine; it's the save that didn't, and losing the race for the folder can't be retried.
      if (err instanceof AlreadyPickedUp) throw new Told(`${err.message}. Refresh the page.`, true);
      throw new Told(`The submission was read but couldn't be saved (${(err as Error).message}). Nothing was saved, and ${folder} stays in the inbox; try again.`);
    }
  } catch (err) {
    // A service that gives no answer at all throws a raw "fetch failed": say what that means (UX-059).
    send(err instanceof Told ? { type: "error", message: err.message, final: err.final } : { type: "error", message: describeServiceError(err, "document reader") });
    return null;
  }
  send({ type: "stored", id: stored.id, reference: stored.reference, message: `Saved as ${stored.reference}; opening intake review` });
  return stored;
}
