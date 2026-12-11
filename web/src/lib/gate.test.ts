import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { AUTH_USER_HEADER, loadUsers } from "./basic-auth.ts";
import { basicUser, checkRequest, forwardedHeaders, PUBLIC_PATH, requestUser } from "./gate.ts";
import { FAILED_SIGNINS, noteFailedSignIn, signInLimited, UNKNOWN_USER, type FailureWindows } from "./login-meta.ts";
import { signSession } from "./session.ts";

const KEY = "test-signing-key";
const users = loadUsers({ BASIC_AUTH_USERS: "underwriter1:one,underwriter2:two" });
const cookie = (name: string) => signSession(name, KEY, new Date(Date.now() + 60_000));
const basic = (s: string) => `Basic ${Buffer.from(s).toString("base64")}`;

test("the public paths are exact: a look-alike route is gated (CR-099)", () => {
  for (const p of ["/signin", "/signin/", "/signout", "/request-access", "/request-access/", "/api/live", "/api/reports/publish"]) assert.ok(PUBLIC_PATH.test(p), p);
  for (const p of ["/", "/signin-help", "/signinx", "/signout2", "/request-access-admin", "/api/live2", "/api/livestock", "/api/gl", "/api/reports/logins", "/api/reports/publish2", "/x/signin", "/SIGNIN"]) assert.ok(!PUBLIC_PATH.test(p), p);
});

test("the middleware runs on every path except static files, so it can strip the identity header there (CR-099)", () => {
  const matcher = /matcher:\s*"([^"]+)"/.exec(readFileSync("src/middleware.ts", "utf8"))?.[1] ?? "";
  assert.ok(matcher);
  for (const word of ["signin", "signout", "request-access", "api/live"]) assert.ok(!matcher.includes(word), `the matcher must not skip ${word}`);
});

test("a client can't name itself: only a verified user reaches the app (CR-099)", () => {
  const spoofed = new Headers({ [AUTH_USER_HEADER]: "underwriter1", accept: "text/html" });
  assert.equal(forwardedHeaders(spoofed, null).get(AUTH_USER_HEADER), null);
  assert.equal(forwardedHeaders(spoofed, null).get("accept"), "text/html");
  assert.equal(forwardedHeaders(spoofed, "underwriter2").get(AUTH_USER_HEADER), "underwriter2");
  assert.equal(spoofed.get(AUTH_USER_HEADER), "underwriter1", "the original is left alone");
});

test("a session counts only while its login exists (CR-083)", () => {
  assert.equal(requestUser(cookie("underwriter1"), null, users, KEY), "underwriter1");
  assert.equal(requestUser(cookie("removed"), null, users, KEY), null);
  assert.equal(requestUser(cookie("removed"), basic("underwriter2:two"), users, KEY), "underwriter2", "Basic still works beside a stale cookie");
  assert.equal(requestUser(undefined, basic("underwriter1:one"), users, KEY), "underwriter1");
  assert.equal(requestUser(undefined, basic("underwriter1:wrong"), users, KEY), null);
  assert.equal(requestUser("tampered.value", null, users, KEY), null);
  assert.equal(requestUser(cookie("underwriter1"), null, users, "another-key"), null);
});

test("basicUser names HTTP Basic logins only: a live session is not a new login (CR-093)", () => {
  const users = loadUsers({ BASIC_AUTH_USERS: "ann:pw1,bob:pw2" });
  const key = "test-key";
  const basic = `Basic ${Buffer.from("bob:pw2").toString("base64")}`;
  const cookie = signSession("ann", key, new Date(Date.now() + 60_000));
  assert.equal(basicUser(undefined, basic, users, key), "bob");
  assert.equal(basicUser(cookie, basic, users, key), null, "the session is what proved it");
  assert.equal(basicUser(undefined, null, users, key), null);
  assert.equal(requestUser(cookie, null, users, key), "ann");
});

// CR-254: HTTP Basic is held to the sign-in form's limit, on the one per-address count the form keeps.
const limiter = (seen: FailureWindows = new Map()) => ({ seen, limited: (ip: string | null) => signInLimited(seen, ip), fail: (ip: string | null) => noteFailedSignIn(seen, ip) });

test("wrong HTTP Basic passwords from one address get twenty 401s, then a 429 without the password being checked (CR-254)", () => {
  const l = limiter();
  const ip = "203.0.113.9";
  const answers = Array.from({ length: FAILED_SIGNINS.attempts + 1 }, () => checkRequest(undefined, basic("underwriter1:wrong"), users, KEY, ip, l));
  for (const a of answers.slice(0, -1)) assert.deepEqual(a, { user: null, basic: false, limited: false, failed: "underwriter1" });
  assert.deepEqual(answers.at(-1), { user: null, basic: false, limited: true, failed: null });
  assert.equal(signInLimited(l.seen, ip), true, "the sign-in form is limited for that address too");
  assert.deepEqual(checkRequest(undefined, basic("underwriter1:one"), users, KEY, ip, l), { user: null, basic: false, limited: true, failed: null },
    "the right password from a limited address is refused unchecked, so a 429 never says a guess was right");
  assert.deepEqual(checkRequest(undefined, basic("underwriter2:two"), users, KEY, "198.51.100.7", l), { user: "underwriter2", basic: true, limited: false, failed: null },
    "a correct password from another address still gets through");
  assert.deepEqual(checkRequest(cookie("underwriter1"), basic("underwriter1:wrong"), users, KEY, ip, l), { user: "underwriter1", basic: false, limited: false, failed: null },
    "a live session isn't a guess, whatever else the request carries");
});

test("failures the sign-in form counted limit HTTP Basic too (CR-254)", () => {
  const l = limiter();
  for (let n = 0; n < FAILED_SIGNINS.attempts; n++) noteFailedSignIn(l.seen, "203.0.113.9");   // as signInAction counts them
  assert.equal(checkRequest(undefined, basic("underwriter1:one"), users, KEY, "203.0.113.9", l).limited, true);
});

test("a failed Basic attempt names the login it tried only when that login exists; a request with no Basic header is no attempt (CR-254)", () => {
  const l = limiter();
  assert.equal(checkRequest(undefined, basic("underwriter2:wrong"), users, KEY, "203.0.113.9", l).failed, "underwriter2");
  assert.equal(checkRequest(undefined, basic("mallory:guess"), users, KEY, "203.0.113.9", l).failed, UNKNOWN_USER);
  assert.equal(checkRequest(undefined, basic("no-colon"), users, KEY, "203.0.113.9", l).failed, UNKNOWN_USER);
  assert.equal(checkRequest(undefined, "Basic %%%", users, KEY, "203.0.113.9", l).failed, UNKNOWN_USER);
  assert.equal(l.seen.get("203.0.113.9")?.count, 4);
  for (const authorization of [null, "Bearer token", ""]) {
    assert.deepEqual(checkRequest(cookie("removed"), authorization, users, KEY, "203.0.113.9", l), { user: null, basic: false, limited: false, failed: null });
  }
  assert.equal(l.seen.get("203.0.113.9")?.count, 4, "no Basic header, nothing counted");
  assert.deepEqual(checkRequest(undefined, basic("underwriter1:wrong"), users, KEY, null, l), { user: null, basic: false, limited: false, failed: "underwriter1" },
    "an address the gate can't name is never limited, as on the form");
});

test("the middleware and the sign-in form share one limiter and one sign-in log (CR-254)", () => {
  const middleware = readFileSync("src/middleware.ts", "utf8");
  const form = readFileSync("src/app/signin/actions.ts", "utf8");
  for (const fn of ["tooManyFailedSignIns", "countFailedSignIn"]) {
    assert.match(form, new RegExp(`\\b${fn}\\b`));
    assert.match(middleware, new RegExp(`\\b${fn}\\b`), `middleware uses ${fn}`);
  }
  assert.match(middleware, /import \{[^}]*\btooManyFailedSignIns\b[^}]*\} from "@\/lib\/login-events"/);
  assert.match(middleware, /\bnoteFailedApiLogin\b/);
});
