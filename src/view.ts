import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import type { PublicUser } from "./models/user.model";

/**
 * Renderer di-inject saat boot supaya file ini tetap netral platform:
 * - server/Docker → Eta dengan filesystem (`views/*.eta.html`, hot reload)
 * - Cloudflare Workers → Eta core + template yang sudah di-inline saat build
 */
export interface TemplateEngine {
  render(name: string, data: Record<string, unknown>): string;
}

let current: TemplateEngine | null = null;

export function configureViews(engine: TemplateEngine): void {
  current = engine;
}

function engine(): TemplateEngine {
  if (!current) {
    throw new Error(
      "View engine belum dikonfigurasi — panggil configureViews() saat boot (lihat src/index.ts / src/worker.ts)."
    );
  }
  return current;
}

export type Flash = { type: "success" | "error"; message: string } | null;

/** Hono context variables set by middleware (typed `c.get`). */
export type AppEnv = {
  Variables: {
    user: PublicUser | null;
    flash: Flash;
    userId: string;
  };
};

/** Render Eta template → HTML response. Laravel-like `return view(...)`. */
export function view(
  c: Context<AppEnv>,
  template: string,
  data: Record<string, unknown> = {}
) {
  const user = c.get("user");
  const flash = c.get("flash");
  return c.html(
    engine().render(template, {
      user,
      flash,
      path: c.req.path,
      ...data,
    })
  );
}

/**
 * Render a view *fragment* (no layout) — used by HTMX partial responses.
 *
 * Keeps the project rule intact: mutations still go through form POST and the
 * server still answers with HTML. Nothing here is JSON.
 */
export function renderFragment(template: string, data: Record<string, unknown> = {}) {
  return engine().render(template, data);
}

/** Redirect (PRG — Post/Redirect/Get). */
export function redirect(c: Context, to: string, status: 301 | 302 = 302) {
  return c.redirect(to, status);
}

/** Set flash message via cookie (read once, then deleted). */
function setFlash(c: Context, type: "success" | "error", message: string) {
  setCookie(c, "flash", JSON.stringify({ type, message }), {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 60,
  });
}

export function flashSuccess(c: Context, message: string) {
  setFlash(c, "success", message);
}

export function flashError(c: Context, message: string) {
  setFlash(c, "error", message);
}

/** Read + delete flash from cookie (called in locals middleware). */
export function consumeFlash(c: Context): Flash {
  const raw = getCookie(c, "flash");
  if (!raw) return null;
  deleteCookie(c, "flash");
  try {
    const parsed = JSON.parse(raw);
    return parsed.type && parsed.message ? parsed : null;
  } catch {
    return null;
  }
}
