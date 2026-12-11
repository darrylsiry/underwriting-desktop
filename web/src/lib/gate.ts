// The sign-in gate's decisions, pure for node:test: which paths are public, who a request proves it
// is, and the headers the app is allowed to see. middleware.ts applies them to every request.
import { AUTH_USER_HEADER, authenticate, type Users } from "./basic-auth.ts";
import { UNKNOWN_USER } from "./login-meta.ts";
import { verifySession } from "./session.ts";

/** Reachable without signing in (the publish route has its own token). Anchored, so a route added as /signin-help is gated, not public by accident. */
export const PUBLIC_PATH = /^\/(signin|signout|request-access|api\/live|api\/reports\/publish)(\/|$)/;

/** Who the request proves it is: a live session of a login that still exists (CR-083), or HTTP Basic. */
export function requestUser(cookie: string | undefined, authorization: string | null, users: Users, key: string): string | null {
  return sessionUser(cookie, users, key) ?? authenticate(authorization, users);
}

const sessionUser = (cookie: string | undefined, users: Users, key: string) => {
  const name = verifySession(cookie, key);
  return name && users.has(name) ? name : null;
};

/** The login when HTTP Basic is what proved it, for the sign-in report: a browser session isn't a new login (CR-093). */
export function basicUser(cookie: string | undefined, authorization: string | null, users: Users, key: string): string | null {
  return sessionUser(cookie, users, key) ? null : authenticate(authorization, users);
}

/** The sign-in form's per-address limit (login-events.ts keeps the one count both routes add to). */
export type SignInLimiter = { limited: (ip: string | null) => boolean; fail: (ip: string | null) => void };

/**
 * Who the request proves it is (`basic`: HTTP Basic proved it, for the sign-in report), with HTTP Basic
 * held to the sign-in form's limit (CR-254). A live session is never a guess. A Basic header from an
 * address that has failed too often is refused unchecked (`limited`), so the answer can't say whether
 * the guess was right; a wrong one counts toward the limit and `failed` names the login it tried, or
 * UNKNOWN_USER when that isn't a login we have.
 */
export function checkRequest(cookie: string | undefined, authorization: string | null, users: Users, key: string, ip: string | null, limiter: SignInLimiter):
  { user: string | null; basic: boolean; limited: boolean; failed: string | null } {
  const session = sessionUser(cookie, users, key);
  if (session) return { user: session, basic: false, limited: false, failed: null };
  if (!authorization?.startsWith("Basic ")) return { user: null, basic: false, limited: false, failed: null };
  if (limiter.limited(ip)) return { user: null, basic: false, limited: true, failed: null };
  const user = authenticate(authorization, users);
  if (user) return { user, basic: true, limited: false, failed: null };
  limiter.fail(ip);
  const tried = basicName(authorization);
  return { user: null, basic: false, limited: false, failed: tried !== null && users.has(tried) ? tried : UNKNOWN_USER };
}

/** The user name a Basic header carries, right or wrong; null when it carries none. */
function basicName(authorization: string): string | null {
  const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
  const i = decoded.indexOf(":");
  return i < 0 ? null : decoded.slice(0, i);
}

/** The request's headers as the app sees them: only a verified user is named, whatever the client sent (CR-099). */
export function forwardedHeaders(request: Headers, user: string | null): Headers {
  const headers = new Headers(request);
  headers.delete(AUTH_USER_HEADER);
  if (user) headers.set(AUTH_USER_HEADER, user);
  return headers;
}
