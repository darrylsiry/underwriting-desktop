import { NextResponse, type NextRequest } from "next/server";
import { loadUsers } from "@/lib/basic-auth";
import { checkRequest, forwardedHeaders, PUBLIC_PATH } from "@/lib/gate";
import { countFailedSignIn, noteApiLogin, noteFailedApiLogin, signInRetryAfter, tooManyFailedSignIns } from "@/lib/login-events";
import { clientInfo } from "@/lib/login-meta";
import { SESSION_COOKIE, sessionKey } from "@/lib/session";

// The sign-in gate for the public deployment, on when BASIC_AUTH_USERS (or BASIC_AUTH_PASSWORD) is
// set as a Fly secret; off locally. A browser signs in on /signin and carries a signed session
// cookie; other systems and agents send the same logins with HTTP Basic (the API and the MCP
// endpoint document that). Node runtime so secrets are read at runtime and compared in constant time.
// Runs on every path but static files: the public pages stay open (lib/gate.ts), but only here can
// a client-sent identity header be removed (CR-099).
export const config = { runtime: "nodejs", matcher: "/((?!_next/static|_next/image|favicon.ico).*)" };

const CHALLENGE = { "WWW-Authenticate": 'Basic realm="Underwriting Desktop", charset="UTF-8"' };
// CR-254: HTTP Basic counts toward the sign-in form's own limit, on the same per-address count.
const LIMITER = { limited: tooManyFailedSignIns, fail: countFailedSignIn };

export function middleware(req: NextRequest) {
  const users = loadUsers(process.env);
  const { ip } = clientInfo(req.headers);
  const seen = users.size ? checkRequest(req.cookies.get(SESSION_COOKIE)?.value, req.headers.get("authorization"), users, sessionKey(process.env), ip, LIMITER) : null;
  const name = seen?.user ?? null;
  const path = req.nextUrl.pathname;
  if (seen?.limited) {
    // CR-254: as on the sign-in form, an address that has failed too often isn't heard until its window ends:
    // the password wasn't checked, on any path, so the answer says nothing about whether it was right.
    const wait = signInRetryAfter(ip);
    const minutes = Math.ceil(wait / 60);
    const message = `Too many failed sign-ins from your network. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    const limited = { "Retry-After": String(wait), "Cache-Control": "no-store" };
    return path.startsWith("/api/")
      ? NextResponse.json({ error: { code: "too_many_attempts", message } }, { status: 429, headers: limited })
      : new NextResponse(message, { status: 429, headers: { ...limited, "Content-Type": "text/plain; charset=utf-8" } });
  }
  // CR-254: a wrong Basic password is in the sign-in log too (one row per address and hour).
  if (seen?.failed) noteFailedApiLogin(seen.failed, req.headers);
  // Only this middleware may say who is signed in: anything the client sent under that name is dropped.
  const headers = forwardedHeaders(req.headers, name);
  if (PUBLIC_PATH.test(path)) return NextResponse.next({ request: { headers } });
  if (!users.size) {
    // Fail closed on the public deployment (SEC-001): with no logins configured, Fly would otherwise
    // serve the whole desk to anyone. Locally (no FLY_APP_NAME) the gate stays off as before;
    // AUTH_DISABLED=1 opens it on purpose elsewhere.
    if (process.env.FLY_APP_NAME && process.env.AUTH_DISABLED !== "1") {
      return new NextResponse("Sign-in is not configured on this deployment (set the BASIC_AUTH_USERS secret).",
        { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
    return NextResponse.next({ request: { headers } });
  }

  if (name) {
    // Every HTTP Basic caller shows up in the sign-in report, whichever route it reached (CR-093).
    if (seen?.basic) noteApiLogin(name, req.headers);
    return NextResponse.next({ request: { headers } });
  }

  if (path.startsWith("/api/")) {
    // API and MCP callers: a JSON error and the Basic challenge their clients understand.
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Authentication required: send an Underwriting Desktop login with HTTP Basic authentication (Authorization: Basic base64(user:password))." } },
      { status: 401, headers: { ...CHALLENGE, "Cache-Control": "no-store" } });
  }
  const navigation = req.method === "GET" && (req.headers.get("accept") ?? "").includes("text/html");
  if (navigation) {
    // A person: the sign-in page, which comes back here afterwards.
    const signin = new URL("/signin", req.url);
    const next = `${path}${req.nextUrl.search}`;
    if (next !== "/") signin.searchParams.set("next", next);
    return NextResponse.redirect(signin);
  }
  // A page's own fetch (the assistant, the inbox panel) after the session ended: no browser prompt, just the answer.
  return NextResponse.json({ error: { code: "unauthorized", message: "Your sign-in has ended. Reload the page to sign in again." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
}
