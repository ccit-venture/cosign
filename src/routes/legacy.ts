import { Hono } from "hono";

/**
 * Old URLs → English (301), so bookmarks, shared links, and in-flight forms
 * from before the rename keep working.
 *
 * Keep this list in sync with `AGENTS.md` — every entry here is a path we
 * promised to honor forever, so add new ones only when a public URL moves.
 */
const MOVES: [from: string, to: string][] = [
  ["/karya", "/works"],
  ["/profil", "/profile"],
  ["/studio/karya", "/studio/works"],
  ["/studio/publications", "/studio/works"],
  ["/admin/log", "/admin/logs"],
];

/** Old Indonesian query params → English, preserving the rest of the query. */
const QUERY_MOVES: [from: string, to: string][] = [["kategori", "category"]];

/** Rewrite `pathname` (when given) and the renamed query params. */
function rewrite(url: string, move?: [from: string, to: string]): string {
  const parsed = new URL(url);

  if (move) {
    const [from, to] = move;
    parsed.pathname = parsed.pathname.startsWith(from)
      ? to + parsed.pathname.slice(from.length)
      : to;
  }

  // Rebuilt in place so the parameter order of the incoming URL survives
  // (a redirect target should look like the URL the user just typed).
  if (QUERY_MOVES.some(([from]) => parsed.searchParams.has(from))) {
    const params = new URLSearchParams();
    for (const [key, value] of parsed.searchParams) {
      params.append(QUERY_MOVES.find(([from]) => from === key)?.[1] ?? key, value);
    }
    parsed.search = params.toString();
  }

  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Mounted before the real routes. Redirects answer GET only — a form POST to
 * an old path is not replayed; the user lands on the English page instead.
 */
export function legacyRedirects() {
  const app = new Hono();

  // Same page, renamed query param only (`/?kategori=design`).
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET") return await next();
    const url = new URL(c.req.url);
    if (!QUERY_MOVES.some(([from]) => url.searchParams.has(from))) return await next();
    return c.redirect(rewrite(c.req.url), 301);
  });

  for (const [from, to] of MOVES) {
    app.get(from, (c) => c.redirect(rewrite(c.req.url, [from, to]), 301));
    app.get(`${from}/*`, (c) => c.redirect(rewrite(c.req.url, [from, to]), 301));
  }

  return app;
}
