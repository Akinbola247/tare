import "server-only";
import fs from "node:fs";
import path from "node:path";
import { isSyncing, publicKey, syncState, syncWallet, withPublicReview } from "./chain";
import { db, getEvents, transaction } from "./db";
import { HttpError } from "./http";
import { getTokens } from "./market";
import { withNetwork } from "./network";

const RETENTION = 24 * 3600000;
let active = 0;
const TABLES = ["events", "sync_state", "sync_heads", "pending_events", "sync_accounts"];

export function deletePublicReview(wallet: string) {
  const key = publicKey(wallet);
  if (isSyncing(key)) return;
  transaction(() => {
    for (const table of TABLES) db().prepare(`DELETE FROM ${table} WHERE wallet=?`).run(key);
    db().prepare("DELETE FROM public_reviews WHERE wallet=?").run(wallet);
  });
}

export function cleanPublicReviews() {
  const rows = db().prepare("SELECT wallet FROM public_reviews WHERE updated<?").all(Date.now() - RETENTION) as { wallet: string }[];
  for (const row of rows) deletePublicReview(row.wallet);
}

export async function publicReview(wallet: string, mode: "start" | "older" | "read") {
  return withNetwork("mainnet", async () => {
    const key = publicKey(wallet);
    let failure: string | null = null;
    if (mode !== "read") {
      cleanPublicReviews();
      const existing = db().prepare("SELECT wallet FROM public_reviews WHERE wallet=?").get(wallet);
      if (!existing) {
        const file = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "tare.sqlite");
        const disk = fs.statfsSync(path.dirname(file));
        if (disk.bavail * disk.bsize < 100 * 1024 * 1024) throw new HttpError(503, "Wallet reviews are temporarily unavailable. Please try again later.");
      }
      const count = (db().prepare("SELECT COUNT(*) AS n FROM events WHERE wallet=?").get(key) as { n: number }).n;
      if (count >= 3000) throw new HttpError(422, "This wallet has more than 3,000 transactions, which exceeds the limit for a public review.");
      db().prepare("INSERT INTO public_reviews(wallet,updated) VALUES(?,?) ON CONFLICT(wallet) DO UPDATE SET updated=excluded.updated")
        .run(wallet, Date.now());
      const state = syncState(key);
      const recent = state.complete && state.updatedAt != null && Date.now() - state.updatedAt < 5 * 60000;
      if (!recent || mode === "older" && !state.complete) {
        if (active >= 3) throw new HttpError(503, "Several wallet reviews are running. Continue your review in a moment.");
        active++;
        try {
          const result = await withPublicReview(() => syncWallet(wallet, mode === "start" && state.started ? "latest" : "older"));
          failure = result.failure;
        } catch (error) {
          if (error instanceof HttpError && error.status === 409 && isSyncing(key)) {
            failure = "This wallet is already syncing.";
          } else throw error;
        } finally {
          active--;
        }
      }
    }
    const events = getEvents(key);
    const mints = [...new Set(events.flatMap(e => e.changes.map(c => c.mint)))];
    const state = syncState(key);
    // Fetch token names once the import pauses or finishes to avoid repeated requests.
    const tokens = mode === "read" || state.complete || failure ? await getTokens(mints).catch(() => []) : [];
    return { wallet, events, tokens, sync: state, failure };
  });
}

export function copyPublicReview(wallet: string) {
  const key = publicKey(wallet);
  if (isSyncing(key) || isSyncing(wallet)) return;
  if (db().prepare("SELECT 1 FROM sync_state WHERE wallet=?").get(wallet)) return;
  if (!db().prepare("SELECT 1 FROM sync_state WHERE wallet=?").get(key)) return;
  transaction(() => {
    const columns: Record<string, string> = {
      events: "signature,slot,data",
      sync_state: "cursor,complete,updated",
      sync_heads: "signature",
      pending_events: "signature,slot",
      sync_accounts: "account,cursor,head,initialized,complete,refresh",
    };
    for (const [table, cols] of Object.entries(columns)) {
      db().prepare(`INSERT OR IGNORE INTO ${table}(wallet,${cols}) SELECT ?,${cols} FROM ${table} WHERE wallet=?`).run(wallet, key);
    }
  });
}
