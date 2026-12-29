import "server-only";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { Annotation, ChainEvent, Settings } from "../types";
import { separateTip } from "../tips";
import { network } from "./network";

const globalDb = globalThis as unknown as { tareDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (globalDb.tareDb) return globalDb.tareDb;
  const file = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "tare.sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS usage_counts (
      day TEXT NOT NULL, event TEXT NOT NULL, network TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(day, event, network)
    );
    CREATE TABLE IF NOT EXISTS public_reviews (
      wallet TEXT PRIMARY KEY, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reserve_tracking (
      signature TEXT PRIMARY KEY, wallet TEXT NOT NULL,
      status TEXT NOT NULL, value_usd REAL
    );
    CREATE TABLE IF NOT EXISTS tax_payments (
      wallet TEXT NOT NULL, cluster TEXT NOT NULL, year TEXT NOT NULL,
      amount REAL NOT NULL,
      PRIMARY KEY(wallet, cluster, year)
    );
    CREATE TABLE IF NOT EXISTS historical_prices (
      mint TEXT NOT NULL, hour INTEGER NOT NULL, price REAL NOT NULL,
      PRIMARY KEY(mint, hour)
    );
    CREATE TABLE IF NOT EXISTS card_notifications (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, type TEXT NOT NULL,
      message TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS card_notifications_wallet ON card_notifications(wallet, created);
    CREATE TABLE IF NOT EXISTS sync_accounts (
      wallet TEXT NOT NULL, account TEXT NOT NULL, cursor TEXT, head TEXT,
      initialized INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0,
      refresh INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(wallet, account)
    );
    CREATE TABLE IF NOT EXISTS market_cache (
      key TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS challenges (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      wallet TEXT PRIMARY KEY, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      wallet TEXT NOT NULL, signature TEXT NOT NULL, slot INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(wallet, signature)
    );
    CREATE TABLE IF NOT EXISTS sync_state (
      wallet TEXT PRIMARY KEY, cursor TEXT, complete INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_heads (
      wallet TEXT PRIMARY KEY, signature TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_events (
      wallet TEXT NOT NULL, signature TEXT NOT NULL, slot INTEGER NOT NULL,
      PRIMARY KEY(wallet, signature)
    );
    CREATE TABLE IF NOT EXISTS annotations (
      wallet TEXT NOT NULL, signature TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(wallet, signature)
    );
    CREATE TABLE IF NOT EXISTS watchlist (
      wallet TEXT NOT NULL, mint TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(wallet, mint)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL, created INTEGER NOT NULL, signature TEXT
    );
    CREATE TABLE IF NOT EXISTS card_payments (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reserves (
      signature TEXT PRIMARY KEY, wallet TEXT NOT NULL, cluster TEXT NOT NULL,
      destination TEXT NOT NULL, asset TEXT NOT NULL, amount TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reserve_requests (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devnet_mints (
      reference TEXT PRIMARY KEY, mint TEXT NOT NULL UNIQUE, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devnet_events (
      wallet TEXT NOT NULL, signature TEXT NOT NULL, slot INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(wallet, signature)
    );
    CREATE TABLE IF NOT EXISTS devnet_annotations (
      wallet TEXT NOT NULL, signature TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(wallet, signature)
    );
    CREATE TABLE IF NOT EXISTS devnet_orders (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL, created INTEGER NOT NULL, signature TEXT
    );
  `);
  // Older databases do not record whether a card notification was for a test card.
  const columns = database.prepare("PRAGMA table_info(card_notifications)").all() as { name: string }[];
  if (!columns.some(c => c.name === "sandbox")) database.exec("ALTER TABLE card_notifications ADD COLUMN sandbox INTEGER");
  reclassifyTippedSwaps(database);
  globalDb.tareDb = database;
  return database;
}

// Swaps that included a SOL tip used to be saved as unrecognized transactions. Values are filled in on the next sync.
function reclassifyTippedSwaps(database: DatabaseSync) {
  if ((database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version >= 1) return;
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const table of ["events", "devnet_events"]) {
      const rows = database.prepare(`SELECT wallet,signature,data FROM ${table}
        WHERE json_extract(data,'$.kind')='other' AND json_array_length(data,'$.changes')=3`).all() as { wallet: string; signature: string; data: string }[];
      for (const row of rows) {
        const event = JSON.parse(row.data) as ChainEvent;
        const { changes, tip } = separateTip(event.changes);
        if (!tip) continue;
        const next = { ...event, kind: "swap", changes, feeSol: event.feeSol + tip, feeUsd: null, valueUsd: null, valueSource: null, valuationAttemptedAt: undefined };
        database.prepare(`UPDATE ${table} SET data=? WHERE wallet=? AND signature=?`).run(JSON.stringify(next), row.wallet, row.signature);
      }
    }
    database.exec("PRAGMA user_version=1; COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function transaction<T>(fn: () => T): T {
  const database = db();
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function getSettings(wallet: string): Settings {
  const row = db().prepare("SELECT data FROM settings WHERE wallet=?").get(wallet) as { data: string } | undefined;
  return row ? JSON.parse(row.data) : { taxRate: null, method: "average" };
}

export function saveSettings(wallet: string, settings: Settings) {
  db().prepare("INSERT INTO settings(wallet,data) VALUES(?,?) ON CONFLICT(wallet) DO UPDATE SET data=excluded.data")
    .run(wallet, JSON.stringify(settings));
}

export function getEvents(wallet: string): ChainEvent[] {
  const table = network() === "devnet" ? "devnet_events" : "events";
  const rows = db().prepare(`SELECT data FROM ${table} WHERE wallet=? ORDER BY slot, rowid`).all(wallet) as { data: string }[];
  return rows.map(r => JSON.parse(r.data));
}

export function saveEvent(wallet: string, event: ChainEvent) {
  const table = network() === "devnet" ? "devnet_events" : "events";
  db().prepare(`INSERT INTO ${table}(wallet,signature,slot,data) VALUES(?,?,?,?) ON CONFLICT(wallet,signature) DO UPDATE SET data=excluded.data`)
    .run(wallet, event.signature, event.slot, JSON.stringify(event));
}

export function getAnnotations(wallet: string): Record<string, Annotation> {
  const table = network() === "devnet" ? "devnet_annotations" : "annotations";
  const rows = db().prepare(`SELECT signature,data FROM ${table} WHERE wallet=?`).all(wallet) as { signature: string; data: string }[];
  return Object.fromEntries(rows.map(r => [r.signature, JSON.parse(r.data)]));
}
