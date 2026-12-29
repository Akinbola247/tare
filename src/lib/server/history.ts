import "server-only";
import { db } from "./db";
import { cached, external, HttpError } from "./http";
import { queued } from "./market";
import { isAddress } from "../format";
import { STABLES, type Candle } from "../types";

export interface PriceRequest { mint: string; time: number }

const HOUR = 3600;
const missing = new Map<string, number>();
let llamaUnavailableUntil = 0;

function bucket(time: number) {
  return Math.floor(time / HOUR) * HOUR;
}

function keyOf(mint: string, hour: number) {
  return `${mint}:${hour}`;
}

function stored(mint: string, hour: number): number | null {
  const row = db().prepare("SELECT price FROM historical_prices WHERE mint=? AND hour=?").get(mint, hour) as { price: number } | undefined;
  return row?.price ?? null;
}

function store(mint: string, hour: number, price: number) {
  // Only persist completed hours, so a price from early in the current hour is not reused indefinitely.
  if (hour + HOUR <= Date.now() / 1000) {
    db().prepare("INSERT OR REPLACE INTO historical_prices(mint,hour,price) VALUES(?,?,?)").run(mint, hour, price);
  }
}

const current = new Map<string, { price: number; expires: number }>();

function lookup(mint: string, hour: number): number | null {
  const c = current.get(keyOf(mint, hour));
  if (c && c.expires > Date.now()) return c.price;
  return stored(mint, hour);
}

function remember(mint: string, hour: number, price: number) {
  if (current.size > 10000) current.clear();
  current.set(keyOf(mint, hour), { price, expires: Date.now() + 10 * 60000 });
  store(mint, hour, price);
}

function markMissing(key: string, duration = 10 * 60000) {
  if (missing.size > 10000) {
    for (const [k, until] of missing) if (until <= Date.now()) missing.delete(k);
    if (missing.size > 10000) missing.clear();
  }
  missing.set(key, Date.now() + duration);
}

export async function prefetchHistorical(requests: PriceRequest[]) {
  const pending = new Map<string, { mint: string; hour: number }>();
  for (const r of requests) {
    if (!r.time || STABLES.has(r.mint) || !isAddress(r.mint)) continue;
    const hour = bucket(r.time), key = keyOf(r.mint, hour);
    if (lookup(r.mint, hour) != null || (missing.get(key) ?? 0) > Date.now()) continue;
    pending.set(key, { mint: r.mint, hour });
  }
  const list = [...pending.values()];
  for (let i = 0; i < list.length; i += 20) {
    if (llamaUnavailableUntil > Date.now()) break;
    const batch = list.slice(i, i + 20);
    const coins: Record<string, number[]> = {};
    for (const b of batch) {
      const target = Math.min(b.hour + HOUR / 2, Math.floor(Date.now() / 1000));
      (coins["solana:" + b.mint] ??= []).push(target);
    }
    try {
      const params = new URLSearchParams({ coins: JSON.stringify(coins), searchWidth: "2h" });
      const data = await queued("defillama", 150, () => external<{
        coins: Record<string, { prices: { timestamp: number; price: number; confidence?: number }[] }>;
      }>("https://coins.llama.fi/batchHistorical?" + params, {}, "DefiLlama"));
      for (const b of batch) {
        const target = Math.min(b.hour + HOUR / 2, Math.floor(Date.now() / 1000));
        const prices = (data.coins?.["solana:" + b.mint]?.prices ?? [])
          .filter(p => Number.isFinite(p.price) && p.price > 0 && Number.isFinite(p.timestamp) &&
            Math.abs(p.timestamp - target) <= 2 * HOUR && (p.confidence == null || p.confidence >= 0.5))
          .sort((a, c) => Math.abs(a.timestamp - target) - Math.abs(c.timestamp - target));
        if (prices[0]) remember(b.mint, b.hour, prices[0].price);
        else markMissing(keyOf(b.mint, b.hour));
      }
    } catch (error) {
      console.error("Historical prices unavailable", error instanceof HttpError ? error.message : "Unknown error");
      llamaUnavailableUntil = Date.now() + 60000;
      break;
    }
  }
}

export async function historicalToken(mint: string, time: number, fallback = true): Promise<number | null> {
  if (!time || !isAddress(mint)) return null;
  if (STABLES.has(mint)) return 1;
  const hour = bucket(time);
  let price = lookup(mint, hour);
  if (price != null) return price;
  await prefetchHistorical([{ mint, time }]);
  price = lookup(mint, hour);
  if (price != null || !fallback) return price;

  const fallbackKey = "jupiter:" + keyOf(mint, hour);
  if ((missing.get(fallbackKey) ?? 0) > Date.now()) return null;
  try {
    const found = await cached("history-jupiter:" + keyOf(mint, hour), 3600000, async () => {
      const params = new URLSearchParams({
        interval: "1_HOUR", to: String((hour + HOUR) * 1000), candles: "3", type: "price", quote: "usd",
      });
      const data = await queued("jupiter-history", 350, () => external<{ candles: Candle[] }>(
        `https://datapi.jup.ag/v2/charts/${mint}?${params}`, {}, "Jupiter charts"));
      const candles = (data.candles ?? []).map(c => ({ ...c, time: c.time > 1e12 ? Math.floor(c.time / 1000) : c.time }))
        .filter(c => Number.isFinite(c.close) && c.close > 0 && c.time <= time && time - c.time < 2 * HOUR)
        .sort((a, b) => b.time - a.time);
      return candles[0]?.close ?? null;
    });
    if (found != null) remember(mint, hour, found);
    else markMissing(fallbackKey);
    return found;
  } catch {
    markMissing(fallbackKey, 60000);
    return null;
  }
}
