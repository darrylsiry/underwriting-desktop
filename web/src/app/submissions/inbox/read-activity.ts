// The inbox panel's reading loop, apart from React so node:test can drive it (CR-260).
import type { ActivityEvent } from "../activity-panel";

/** What the panel says when the stream closed with neither a saved submission nor an error (CR-260). */
export const CLOSED_EARLY = "The connection closed before the extraction finished. Close this panel and check the inbox: "
  + "if the folder is still listed, nothing was saved and you can extract it again.";

/**
 * Hand each newline-delimited event the extract route streams to `onEvent`, in order. CR-260: a stream that ends
 * without a `stored` or `error` event (the web process restarting mid-extraction, a proxy closing the response) ends
 * with an error saying so, which the panel offers Try again for; the route's own "already picked up" check answers a
 * retry when the file was stored after all. Not when `signal` was aborted: the user closed the panel.
 */
export async function readActivity(body: ReadableStream<Uint8Array>, onEvent: (event: ActivityEvent) => void, signal?: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let settled = false;
  let last = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    buffer += decoder.decode(r.value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const event: ActivityEvent = JSON.parse(line);
      settled ||= event.type === "stored" || event.type === "error";
      last = event.t ?? last;
      onEvent(event);
    }
  }
  if (!settled && !signal?.aborted) onEvent({ type: "error", t: last, message: CLOSED_EARLY });
}
