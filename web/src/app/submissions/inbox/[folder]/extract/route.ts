import { revalidatePath } from "next/cache";
import { CROSS_SITE_REFUSED, sameOrigin } from "@/lib/http";
import { inboxFiles, listInbox } from "@/lib/inbox";
import { INGESTION_SERVICE_URL } from "@/lib/services";
import { filesForm, storeSubmission } from "@/lib/submissions";
import { currentUser } from "@/lib/user";
import { pickUp } from "../../pickup";

export const dynamic = "force-dynamic";

/**
 * Extract one drop-folder submission and stream what's happening as newline-delimited JSON, for the
 * live activity panel: the ingestion service's events (steps, fields, losses, Claude's reasoning)
 * are relayed as they arrive, then the submission is stored and a final `stored` event names it.
 */
export async function POST(req: Request, { params }: { params: Promise<{ folder: string }> }) {
  // Spends a Claude call and creates a submission in the user's name: only this site's own page may ask (CR-065).
  if (!sameOrigin(req.headers)) return new Response(CROSS_SITE_REFUSED, { status: 403, headers: { "Content-Type": "text/plain" } });
  const { folder } = await params;
  const actor = await currentUser();
  const started = Date.now();
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>, t = (Date.now() - started) / 1000) =>
        controller.enqueue(encoder.encode(JSON.stringify({ ...event, t: Math.round(t * 100) / 100 }) + "\n"));
      try {
        await pickUp(folder, actor, send, {
          waiting: listInbox,
          files: inboxFiles,
          extract: (files) => fetch(`${INGESTION_SERVICE_URL}/extract/stream`, {
            method: "POST", body: filesForm(files),
            signal: AbortSignal.any([req.signal, AbortSignal.timeout(300_000)]),
          }),
          store: async (...args) => {
            const stored = await storeSubmission(...args);
            revalidatePath("/submissions");
            return stored;
          },
          service: new URL(INGESTION_SERVICE_URL).host,
        }, started);
      } finally {
        controller.close();
      }
    },
  });

  return new Response(body, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
