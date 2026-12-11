import { env } from "bun";
import { BunSqliteDriver } from "../src/data/bun-sqlite";
import { migrate } from "../src/data/migrate";
import { UserModel } from "../src/models/user.model";

/**
 * Manage privileged roles from the command line (server/SQLite).
 *
 *   bun run admin:grant <username>       → admin
 *   bun run superadmin:grant <username>  → superadmin (highest role)
 *   bun run admin:revoke <username>      → member
 *
 * Privileged accounts can only be created here — there is no self-service path,
 * and a superadmin account cannot be changed from the admin panel at all.
 *
 * Untuk Cloudflare D1 tidak ada CLI lokal; pakai `wrangler d1 execute`
 * (lihat docs/DEPLOY.md §6).
 */
const [command, username] = process.argv.slice(2);

const USAGE = [
  "Usage:",
  "  bun run admin:grant <username>       → role admin",
  "  bun run superadmin:grant <username>  → role superadmin",
  "  bun run admin:revoke <username>      → role member",
].join("\n");

if (!username || !command || !["grant", "revoke", "superadmin"].includes(command)) {
  console.error(USAGE);
  process.exit(1);
}

const driver = BunSqliteDriver.open(env.DB_FILE || "data/app.db");
await migrate(driver);

const users = new UserModel(driver);
const id = await users.idByUsername(username);

if (!id) {
  console.error(`✖ User "${username}" not found. Register the account first, then run this again.`);
  driver.close();
  process.exit(1);
}

const role = command === "grant" ? "admin" : command === "superadmin" ? "superadmin" : "member";
await users.setRole(id, role);
console.log(`✔ @${username} is now ${role}.`);
driver.close();
