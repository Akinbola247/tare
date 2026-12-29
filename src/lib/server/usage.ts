import "server-only";
import { headers } from "next/headers";
import type { UsageEvent } from "../usage";
import { db } from "./db";

/** Adds one to a daily total. Never store wallets, IP addresses, or other identifiers here. */
export async function countUsage(event: UsageEvent, network: string) {
  try {
    // Browser tests identify themselves so they don't inflate the totals.
    if ((await headers()).get("user-agent")?.includes("TareTest")) return;
    db().prepare(`INSERT INTO usage_counts(day,event,network,count) VALUES(?,?,?,1)
      ON CONFLICT(day,event,network) DO UPDATE SET count=count+1`)
      .run(new Date().toISOString().slice(0, 10), event, network);
  } catch (error) {
    console.error("Usage count failed", error instanceof Error ? error.message : "Unknown error");
  }
}
