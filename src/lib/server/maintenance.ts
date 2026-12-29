import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { db } from "./db";
import { cached } from "./http";

const RETENTION = 7 * 86400000;
const INTERVAL = 6 * 3600000;

function backupDir() {
  const file = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "tare.sqlite");
  return path.join(path.dirname(file), "backups");
}

export function listBackups() {
  const dir = backupDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => /^tare-\d+\.sqlite$/.test(name))
    .map(name => ({ name, created: Number(name.slice(5, -7)) }))
    .sort((a, b) => b.created - a.created);
}

let backupError = false;

export function backupDatabase() {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const created = Date.now();
  const final = path.join(dir, `tare-${created}.sqlite`);
  const temp = final + ".tmp";
  try {
    db().prepare("VACUUM INTO ?").run(temp);
    fs.chmodSync(temp, 0o600);
    const copy = new DatabaseSync(temp, { readOnly: true });
    try {
      const result = copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      if (result.integrity_check !== "ok") throw new Error("Database backup failed its integrity check.");
    } finally {
      copy.close();
    }
    fs.renameSync(temp, final);
    for (const b of listBackups()) {
      if (created - b.created > RETENTION) fs.unlinkSync(path.join(dir, b.name));
    }
    backupError = false;
    console.log(JSON.stringify({ event: "database_backup", status: "ok", created }));
  } catch (error) {
    backupError = true;
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

async function funding(maintain = false) {
  const { devnetFundingStatus } = await import("./devnet");
  return devnetFundingStatus(maintain);
}

export async function operationalStatus() {
  return cached("operational-status", 60000, async () => {
    db().prepare("SELECT 1").get();
    const backups = listBackups();
    const latest = backups[0]?.created ?? null;
    let devnet: { balanceSol: number; low: boolean } | null = null;
    try { devnet = await funding(); } catch { /* report unavailable funding data */ }
    const disk = fs.statfsSync(path.dirname(process.env.DATABASE_PATH || path.join(process.cwd(), "data", "tare.sqlite")));
    const freeBytes = disk.bavail * disk.bsize;
    const warnings: string[] = [];
    if (devnet?.low) warnings.push("Devnet funding is low.");
    if (!devnet) warnings.push("Devnet funding could not be checked.");
    if (process.env.NODE_ENV === "production" && (!latest || Date.now() - latest > 24 * 3600000)) warnings.push("No recent database backup.");
    if (backupError) warnings.push("The latest database backup failed.");
    if (freeBytes < 100 * 1024 * 1024) warnings.push("Database storage is low.");
    const errors = recentErrors.filter(e => Date.now() - e < 15 * 60000).length;
    if (errors >= 10) warnings.push("The server has returned repeated errors.");
    return {
      status: warnings.length ? "degraded" : "ok",
      warnings,
      backup: { latest, count: backups.length },
      devnet,
      storage: { freeMb: Math.floor(freeBytes / 1024 / 1024) },
      serverErrorsLast15Minutes: errors,
    };
  });
}

const globalState = globalThis as unknown as { tareMaintenance?: NodeJS.Timeout; tareErrors?: number[] };
const recentErrors: number[] = globalState.tareErrors ??= [];

export function startMaintenance() {
  if (globalState.tareMaintenance || process.env.NODE_ENV !== "production") return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const latest = listBackups()[0];
      if (!latest || Date.now() - latest.created >= INTERVAL) {
        try { backupDatabase(); }
        catch (error) { console.error("Database backup failed", error instanceof Error ? error.message : "Unknown error"); }
      }
      // Remove expired backups even if creating a new backup failed.
      for (const b of listBackups()) {
        if (Date.now() - b.created > RETENTION) fs.rmSync(path.join(backupDir(), b.name), { force: true });
      }
      try {
        const f = await funding(true);
        if (f.low) console.warn(JSON.stringify({ event: "devnet_funding_low", balanceSol: f.balanceSol }));
      } catch (error) {
        console.error("Devnet funding check failed", error instanceof Error ? error.message : "Unknown error");
      }
      db().prepare("DELETE FROM market_cache WHERE updated<?").run(Date.now() - 7 * 86400000);
      const { cleanPublicReviews } = await import("./public-review");
      cleanPublicReviews();
      const { warmDemo } = await import("./demo");
      await warmDemo();
    } catch (error) {
      console.error("Maintenance failed", error instanceof Error ? error.message : "Unknown error");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run(), 15 * 60000);
  timer.unref();
  globalState.tareMaintenance = timer;
  const initial = setTimeout(() => void run(), 5000);
  initial.unref();
}
