// Prints daily usage totals. Run in the deployment with `npm run usage`.
import { DatabaseSync } from "node:sqlite";

const database = new DatabaseSync(process.env.DATABASE_PATH || "data/tare.sqlite", { readOnly: true });
const rows = database.prepare("SELECT day,event,network,count FROM usage_counts ORDER BY day DESC,event,network").all();
const totals = {};
for (const r of rows) {
  const key = `${r.event} (${r.network})`;
  totals[key] = (totals[key] ?? 0) + r.count;
}
if (!rows.length) console.log("No usage recorded yet.");
else {
  console.log("Totals");
  console.table(totals);
  console.log("By day (UTC)");
  console.table(rows.map(r => ({ ...r })));
}
