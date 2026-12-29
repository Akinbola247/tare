// Runs the production build made by `npm run build`, using .env.local when it exists.
import { cpSync, existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd(), standalone = path.join(root, ".next/standalone");
if (!existsSync(path.join(standalone, "server.js"))) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
// The server changes its working directory, so keep the database in the project folder.
process.env.DATABASE_PATH = path.resolve(root, process.env.DATABASE_PATH || "data/tare.sqlite");
process.env.HOSTNAME = process.env.HOST || "127.0.0.1";
cpSync("public", path.join(standalone, "public"), { recursive: true });
cpSync(".next/static", path.join(standalone, ".next/static"), { recursive: true });
await import(path.join(standalone, "server.js"));
