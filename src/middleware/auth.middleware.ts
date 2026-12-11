import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context, Next } from "hono";
import type { Db } from "../runtime";
import type { AppEnv } from "../view";
import { SessionModel, SESSION_TTL_DAYS } from "../models/session.model";

/**
 * Only allow same-origin relative paths as post-login targets.
 * Blocks open redirects (`//evil.com`, `https://evil.com`, backslash tricks).
 */
export function safeNext(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  if (!value.startsWith("/")) return null;
  if (value.startsWith("//") || value.startsWith("/\\")) return null;
  if (value.includes("://")) return null;
  return value;
}

/** Login URL that remembers the page the user was trying to open. */
export function loginUrl(c: Context<AppEnv>): string {
  const url = new URL(c.req.url);
  const next = url.pathname + url.search;
  if (next === "/" || next === "/studio") return "/studio/login";
  return `/studio/login?next=${encodeURIComponent(next)}`;
}

/**
 * Cookie `secure` only over HTTPS — decided from the request, not from an env
 * var, so http://localhost dev keeps working on both runtimes.
 */
function isSecureRequest(c: Context): boolean {
  return new URL(c.req.url).protocol === "https:";
}

function sessions(db: Db) {
  return new SessionModel(db.driver);
}

/** Get userId from session cookie (null if not logged in). */
export async function getUserId(c: Context<AppEnv>, db: Db): Promise<string | null> {
  const sid = getCookie(c, "sid");
  if (!sid) return null;
  return await sessions(db).findBySid(sid);
}

/** Create new session (httpOnly cookie, 7 days). */
export async function createSession(c: Context<AppEnv>, db: Db, userId: string) {
  const sid = await sessions(db).create(userId);
  setCookie(c, "sid", sid, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c),
    path: "/",
    maxAge: 60 * 60 * 24 * SESSION_TTL_DAYS,
  });
}

/** Delete session from DB + cookie. */
export async function destroySession(c: Context<AppEnv>, db: Db) {
  const sid = getCookie(c, "sid");
  if (sid) await sessions(db).delete(sid);
  deleteCookie(c, "sid");
}

/** Middleware: require login. Sets c.set("userId"). Redirects to login. */
export function requireAuth(db: Db) {
  return async (c: Context<AppEnv>, next: Next) => {
    const userId = await getUserId(c, db);
    if (!userId) return c.redirect(loginUrl(c), 302);
    c.set("userId", userId);
    await next();
  };
}

/**
 * Middleware guest: for login/register pages.
 * Logged-in users are sent to `?next=` when present, otherwise /studio.
 */
export function redirectIfAuthenticated(db: Db) {
  return async (c: Context<AppEnv>, next: Next) => {
    const userId = await getUserId(c, db);
    if (userId) {
      const target = safeNext(c.req.query("next")) ?? "/studio";
      return c.redirect(target, 302);
    }
    await next();
  };
}