import assert from "node:assert/strict";
import { test } from "node:test";
import { checkService } from "./health.ts";

test("a service that answers its health check with an error page is reported by its status, not a parser's complaint (CR-258)", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Bad gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }));
  const c = await checkService("rating-service", "http://rating.test", 1_000);
  assert.equal(c.ok, false);
  assert.match(c.detail, /502/);
  assert.doesNotMatch(c.detail, /Unexpected token|JSON/);
});

test("a healthy service's report still reads as before", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ service: "rating", status: "ok", active_rate_version: "2026.1" }));
  assert.deepEqual(await checkService("rating-service", "http://rating.test", 1_000), { name: "rating-service", kind: "service", ok: true, detail: "active_rate_version: 2026.1" });
});
