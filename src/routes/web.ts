import { Hono } from "hono";
import type { Db } from "../runtime";
import type { AppEnv } from "../view";
import { injectLocals } from "../middleware/locals.middleware";
import { legacyRedirects } from "./legacy";
import { authController } from "../controllers/auth.controller";
import { settingsController } from "../controllers/settings.controller";
import { adminController } from "../controllers/admin.controller";
import { pageController } from "../controllers/page.controller";
import {
  workAdminController,
  workPublicController,
} from "../controllers/work.controller";

/** Web router: all browser pages (server-rendered, form POST). */
export function web(db: Db) {
  const app = new Hono<AppEnv>();

  // Locals: logged-in user + flash message for every page
  app.use("*", injectLocals(db));

  app.route("/", legacyRedirects()); // 301: old Indonesian URLs → English
  app.route("/", pageController(db)); // homepage + profile
  app.route("/studio", authController(db)); // /studio/login, /studio/register, /studio/logout
  app.route("/studio", settingsController(db)); // /studio/settings*
  app.route("/studio", workAdminController(db)); // /studio/work*
  app.route("/", workPublicController(db)); // /works/:id + like
  app.route("/admin", adminController(db)); // /admin/* — moderation panel (admin only)

  return app;
}