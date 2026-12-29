import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { DEMO_PURCHASES, demoLoad, type DemoCard, type DemoResult } from "../demo";
import { exampleTax } from "../example";
import { cardKey, pricing } from "./cards";
import { HttpError } from "./http";
import { vibed as request } from "./trading";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const demoActionSchema = z.object({
  token: z.string().max(100),
  action: z.enum(["coffee", "flight", "tax", "freeze", "unfreeze"]),
});

// Vibed's test system allows 50 cards and can't close them one by one, so visitors share a few that are refilled between uses.
const CLIENT = "tare-demo";
const MAX_CARDS = 10;
const READY = 5;
const IDLE = 10 * 60000;
const GONE = "This test card has been passed on to someone else. Start again to get a new one.";

interface Prepared { id: string; card: DemoCard }
interface DemoState { visits: Map<string, { id: string; used: number }>; reserved: Set<string>; ready: Prepared[]; warming: boolean }
// Kept globally because Next.js loads this file separately for background work and for requests.
const shared = globalThis as unknown as { tareDemo?: DemoState };
const state: DemoState = shared.tareDemo ??= { visits: new Map(), reserved: new Set(), ready: [], warming: false };
const { visits, reserved, ready } = state;

const cents = (n: number) => Math.round(n * 100) / 100;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// The demo only ever uses the test key, whichever network the visitor has selected.
function vibed(path: string, body?: unknown) {
  const key = cardKey("devnet");
  if (!key) throw new HttpError(503, "The test card is not available right now.");
  return request<any>(path, { key, ...(body === undefined ? {} : { body, idempotency: randomUUID() }) });
}

const cardPath = (id: string) => "/cards/" + encodeURIComponent(id);
const spend = (id: string, amount: number, merchant: string) =>
  vibed(`/sandbox${cardPath(id)}/transactions`, { amount_usd: amount, merchant, outcome: "approved" });

/** Creates a payment and completes it with test funds. Vibed's test system can lose a new payment, so it may take two. */
async function pay(body: Record<string, unknown>) {
  for (let created = 0; created < 2; created++) {
    const payment = await vibed("/payments", { ...body, client_ref: CLIENT });
    if (payment.livemode === true || !payment.id) break;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await pause(700);
      try { return await vibed(`/sandbox/payments/${encodeURIComponent(payment.id)}/pay`, {}); }
      catch (error) {
        if (!(error instanceof HttpError && error.message.includes("No such payment"))) throw error;
      }
    }
  }
  throw new HttpError(502, "The test card could not be loaded. Please try again.");
}

/** Reserves a card nobody is using, or null if a new one should be created. */
async function reserveCard(): Promise<string | null> {
  const listed = await vibed("/cards?client_ref=" + CLIENT);
  const cards = ((listed.data ?? []) as any[]).filter(c => c.client_ref === CLIENT && ["active", "frozen"].includes(c.status)).map(c => String(c.id));
  const now = Date.now();
  for (const [token, visit] of visits) if (now - visit.used > IDLE) visits.delete(token);
  const inUse = new Set([...visits.values()].map(v => v.id));
  let id = cards.find(c => !inUse.has(c) && !reserved.has(c));
  if (!id) {
    if (cards.length < MAX_CARDS) return null;
    // Everyone is busy, so take over from whoever has been away the longest.
    const [token, visit] = [...visits].sort((a, b) => a[1].used - b[1].used).find(([, v]) => !reserved.has(v.id) && now - v.used > 60000) ?? [];
    if (!token || !visit) throw new HttpError(503, "All the test cards are in use. Please try again in a minute.");
    visits.delete(token);
    id = visit.id;
  }
  reserved.add(id);
  return id;
}

/** Gets a card ready with exactly what is safe to spend. */
async function prepare(): Promise<Prepared> {
  const { online_card: fee } = await pricing();
  const target = demoLoad(fee);
  const existing = await reserveCard();
  if (!existing) {
    const paid = await pay({ type: "card", card_type: "online", amount_usd: target, name: "Tare demo" });
    const id = String(paid.card_id ?? "");
    if (!id) throw new HttpError(502, "The test card is taking too long. Please try again.");
    reserved.add(id);
    const card = await vibed(cardPath(id));
    return { id, card: { last4: card.last4 ?? null, balance: Number(card.balance_usd), frozen: false } };
  }
  try {
    let card = await vibed(cardPath(existing));
    if (card.frozen || card.status === "frozen") await vibed(cardPath(existing) + "/unfreeze", {});
    const missing = cents(target - Number(card.balance_usd));
    if (missing !== 0) {
      const added = missing > 0 ? Math.max(missing, Number(fee.topup_min_usd ?? 5)) : 0;
      if (added) await pay({ type: "topup", card_id: existing, amount_usd: added });
      if (added > missing) await spend(existing, cents(added - missing), "Demo refill");
      card = await vibed(cardPath(existing));
    }
    return { id: existing, card: { last4: card.last4 ?? null, balance: Number(card.balance_usd), frozen: false } };
  } catch (error) {
    reserved.delete(existing);
    throw error;
  }
}

/** Keeps a few cards ready so visitors don't have to wait. */
export async function warmDemo() {
  if (state.warming || !cardKey("devnet")) return;
  state.warming = true;
  try { while (ready.length < READY) ready.push(await prepare()); }
  catch (error) { console.warn("Test card could not be prepared:", error instanceof Error ? error.message : "Unknown error"); }
  finally { state.warming = false; }
}

export async function startDemo(): Promise<{ token: string; card: DemoCard }> {
  const { id, card } = ready.shift() ?? await prepare();
  const token = randomBytes(24).toString("base64url");
  visits.set(token, { id, used: Date.now() });
  reserved.delete(id);
  void warmDemo();
  return { token, card };
}

export async function demoAction({ token, action }: z.infer<typeof demoActionSchema>): Promise<DemoResult> {
  const visit = visits.get(token);
  if (!visit) throw new HttpError(410, GONE);
  visit.used = Date.now();
  try {
    if (action === "freeze" || action === "unfreeze") {
      await vibed(`${cardPath(visit.id)}/${action}`, {});
      return { card: { frozen: action === "freeze" } };
    }
    // Spending the tax money means spending more than was ever loaded.
    const purchase = action !== "tax" ? DEMO_PURCHASES[action]
      : { merchant: "Luxury watches", amount: cents(demoLoad((await pricing()).online_card) + exampleTax) };
    const { transaction, balance_usd: balance } = await spend(visit.id, purchase.amount, purchase.merchant);
    return {
      card: balance == null ? {} : { balance: Number(balance) },
      purchase: { ...purchase, id: String(transaction.id), approved: transaction.status === "success", reason: transaction.decline_reason ?? null },
    };
  } catch (error) {
    if (!(error instanceof HttpError && error.message.includes("No such card"))) throw error;
    visits.delete(token);
    throw new HttpError(410, GONE);
  }
}
