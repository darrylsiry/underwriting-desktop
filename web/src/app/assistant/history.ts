// What the chat sends as the earlier turns of a conversation. Pure, for node:test.
import type { Turn } from "@/lib/assistant";

type Shown = { role: Turn["role"]; text: string; error?: string; pending?: boolean };

/**
 * The questions and answers so far. An answer that failed, was stopped or is still coming is left out,
 * and so is the question it went with, so the model isn't asked it again ahead of the next one (CR-245).
 */
export const chatHistory = (earlier: Shown[]): Turn[] =>
  earlier
    .filter((m, i) => !m.error && !m.pending && !(m.role === "user" && (earlier[i + 1]?.error || earlier[i + 1]?.pending)))
    .map((m) => ({ role: m.role, text: m.text }));
