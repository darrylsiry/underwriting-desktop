import assert from "node:assert/strict";
import { test } from "node:test";
import { chatHistory } from "./history.ts";

test("a question whose answer failed or was stopped isn't sent again with the next one (CR-245)", () => {
  const shown = [
    { role: "user" as const, text: "q1" }, { role: "assistant" as const, text: "a1" },
    { role: "user" as const, text: "stopped" }, { role: "assistant" as const, text: "", error: "Stopped." },
    { role: "user" as const, text: "failed" }, { role: "assistant" as const, text: "partial", error: "Claude API error 500" },
    { role: "user" as const, text: "q2" }, { role: "assistant" as const, text: "a2" },
  ];
  assert.deepEqual(chatHistory(shown), [
    { role: "user", text: "q1" }, { role: "assistant", text: "a1" }, { role: "user", text: "q2" }, { role: "assistant", text: "a2" },
  ]);
  assert.deepEqual(chatHistory([{ role: "user", text: "q" }, { role: "assistant", text: "", pending: true }]), []);
});
