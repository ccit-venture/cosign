import type { Context, Next } from "hono";
import type { Db } from "../runtime";
import type { AppEnv } from "../view";
import { UserModel, type PublicUser } from "../models/user.model";
import { getUserId } from "./auth.middleware";
import { consumeFlash, type Flash } from "../view";

/**
 * Locals middleware (Laravel-like): resolve logged-in user + flash message
 * for every web request, stored on the context so `view()` can use them.
 */
export function injectLocals(db: Db) {
  return async (c: Context<AppEnv>, next: Next) => {
    // Skip DB work for static asset requests — they never render a view.
    const p = c.req.path;
    if (p.startsWith("/uploads/") || p === "/customizer.js" || p === "/style.css") {
      return next();
    }
    let user: PublicUser | null = null;
    const userId = await getUserId(c, db);
    if (userId) {
      user = await new UserModel(db.driver).findPublic(userId);
    }
    const flash: Flash = consumeFlash(c);
    c.set("user", user);
    c.set("flash", flash);
    await next();
  };
}
