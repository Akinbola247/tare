import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db";
import { cached, external, HttpError } from "./http";
import { network } from "./network";
import { tradingEnabled, vibed as request } from "./trading";
import type { Network } from "../network";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const cardPaymentSchema = z.object({
  type: z.enum(["card", "topup"]),
  cardId: z.string().max(100).optional(),
  cardType: z.enum(["online", "standard"]).default("online"),
  amount: z.number().positive().max(10000).refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7, "Use at most two decimal places."),
  phone: z.string().regex(/^\+[1-9]\d{6,14}$/, "Enter a phone number in international format.").optional(),
  email: z.email().optional(),
  requestId: z.uuid(),
});

// Devnet only ever uses a test key and mainnet only ever uses a live one, so test and real cards cannot mix.
export function cardKey(net: Network = network()) {
  const key = net === "devnet" ? process.env.VIBED_API_KEY : process.env.VIBED_LIVE_API_KEY;
  return key?.startsWith(net === "devnet" ? "vbd_test_" : "vbd_live_") ? key : null;
}

export const cardNetworks = () => ({ mainnet: Boolean(cardKey("mainnet")), devnet: Boolean(cardKey("devnet")) });

const sandbox = () => network() === "devnet";

function vibed<T>(path: string, options: { method?: string; body?: unknown; idempotency?: string } = {}) {
  return request<T>(path, { ...options, key: cardKey() });
}

function checkCardsEnabled() {
  if (!cardKey()) throw new HttpError(503, sandbox() ? "Test virtual cards are not configured yet." : "Real virtual cards are not available yet.");
  if (!sandbox() && !tradingEnabled()) throw new HttpError(403, "Real virtual cards are not enabled on this site.");
}

export function pricing() {
  return cached("card-pricing", 300000, () => external<any>("https://vibed.cards/api/v1/pricing", {}, "Vibed"));
}

function safeCard(input: any) {
  const c = input?.card ?? input ?? {};
  return {
    id: String(c.id ?? ""),
    status: String(c.status ?? "unknown"),
    type: c.type ?? null,
    last4: c.last4 ?? null,
    balance: c.balance_usd ?? null,
    frozen: Boolean(c.frozen || c.status === "frozen"),
    activationPending: Boolean(c.activation_pending),
    balanceAsOf: c.balance_as_of ?? null,
    stale: Boolean(c.stale),
  };
}

async function ownedCards(wallet: string) {
  const result = await vibed<{ data: any[] }>("/cards?client_ref=" + encodeURIComponent(wallet));
  return (result.data ?? []).filter(c => c.client_ref === wallet);
}

async function requireCard(wallet: string, id: string) {
  const card = (await ownedCards(wallet)).find(c => c.id === id);
  if (!card) throw new HttpError(404, "Virtual card not found.");
  return card;
}

export async function listCards(wallet: string) {
  const prices = await pricing();
  if (!cardKey()) return { configured: false, pricing: prices, cards: [], payments: [] };
  const cards = await ownedCards(wallet);
  const details = await Promise.all(cards.map(async c => safeCard(await vibed("/cards/" + encodeURIComponent(c.id)))));
  const rows = db().prepare(`SELECT id,data,created FROM card_payments WHERE wallet=?
    AND COALESCE(json_extract(data,'$.tare_sandbox'),1)=? ORDER BY created DESC LIMIT 20`)
    .all(wallet, sandbox() ? 1 : 0) as { id: string; data: string; created: number }[];
  const payments = [];
  for (const row of rows) {
    let data = JSON.parse(row.data);
    if (data.id && !["completed", "failed", "expired", "underpaid"].includes(data.status)) {
      try {
        const fresh = await vibed<any>("/payments/" + encodeURIComponent(data.id));
        data = { ...data, ...(fresh.payment ?? fresh), tare_sandbox: sandbox() ? 1 : 0 };
        const updated = db().prepare("UPDATE card_payments SET data=? WHERE id=? AND data=?").run(JSON.stringify(data), row.id, row.data);
        if (!updated.changes) {
          const latest = db().prepare("SELECT data FROM card_payments WHERE id=? AND wallet=?").get(row.id, wallet) as { data: string } | undefined;
          if (latest) data = JSON.parse(latest.data);
        }
      } catch { /* retain last known status */ }
    }
    payments.push({ ...data, requestId: row.id, created: row.created });
  }
  return { configured: true, sandbox: sandbox(), pricing: prices, cards: details, payments };
}

export async function createCardPayment(wallet: string, input: z.infer<typeof cardPaymentSchema>) {
  checkCardsEnabled();
  const database = db();
  const existing = database.prepare("SELECT wallet,data FROM card_payments WHERE id=?").get(input.requestId) as
    { wallet: string; data: string } | undefined;
  if (existing) {
    if (existing.wallet !== wallet) throw new HttpError(409, "Duplicate payment request.");
    return JSON.parse(existing.data);
  }

  let type = input.cardType;
  if (input.type === "topup") {
    if (!input.cardId) throw new HttpError(400, "Choose a virtual card.");
    const card = safeCard(await vibed("/cards/" + encodeURIComponent((await requireCard(wallet, input.cardId)).id)));
    if (card.frozen) throw new HttpError(400, "Unfreeze this virtual card before adding money.");
    type = card.type === "online" ? "online" : "standard";
  } else if (type === "standard" && !input.phone) {
    throw new HttpError(400, "Enter your mobile number for a standard virtual card.");
  }
  const prices = await pricing();
  const minimum = type === "online" ? Number(prices.online_card?.topup_min_usd ?? 5)
    : input.type === "card" ? 10 : Number(prices.topup_min_usd ?? 9);
  if (input.amount < minimum) throw new HttpError(400, `The minimum amount is $${minimum}.`);

  const payload = {
    type: input.type,
    amount_usd: input.amount,
    client_ref: wallet,
    ...(input.type === "topup" ? { card_id: input.cardId } : {
      card_type: type,
      ...(input.phone ? { phone: input.phone } : {}),
      ...(input.email ? { email: input.email } : {}),
      name: "Tare",
    }),
  };
  database.prepare("INSERT INTO card_payments(id,wallet,data,created) VALUES(?,?,?,?)")
    .run(input.requestId, wallet, JSON.stringify({ status: "creating", amount_usd: input.amount, tare_sandbox: sandbox() ? 1 : 0 }), Date.now());
  try {
    const result = await vibed<any>("/payments", { body: payload, idempotency: input.requestId });
    const payment = result.payment ?? result;
    if (!payment.id) throw new HttpError(502, "Vibed returned an incomplete payment.");
    const livemode = result.livemode ?? payment.livemode;
    if (livemode != null && livemode === sandbox()) throw new HttpError(502, "Vibed returned a payment for the wrong network.");
    database.prepare("UPDATE card_payments SET data=? WHERE id=?").run(
      JSON.stringify({ ...payment, tare_sandbox: sandbox() ? 1 : 0 }), input.requestId);
    return payment;
  } catch (error) {
    database.prepare("UPDATE card_payments SET data=? WHERE id=?").run(
      JSON.stringify({ status: "unknown", amount_usd: input.amount, tare_sandbox: sandbox() ? 1 : 0 }), input.requestId);
    throw error;
  }
}

export async function cardAction(wallet: string, id: string, action: string) {
  await requireCard(wallet, id);
  const path = "/cards/" + encodeURIComponent(id);
  if (action === "transactions") return vibed(path + "/transactions");
  if (action === "freeze" || action === "unfreeze") {
    // Allow users to freeze live cards even if new spending is disabled.
    return vibed(path + "/" + action, { method: "POST", idempotency: randomUUID() });
  }
  if (action === "reveal") return vibed(path + "?reveal=true");
  if (action === "codes") return vibed(path + "/codes");
  if (action === "wallet") return vibed(path + "/wallet-code", { method: "POST", idempotency: randomUUID() });
  throw new HttpError(400, "Unknown card action.");
}

export async function sandboxPay(wallet: string, id: string) {
  if (!sandbox()) throw new HttpError(403, "Test payments are only available on devnet.");
  checkCardsEnabled();
  const row = db().prepare("SELECT data FROM card_payments WHERE id=? AND wallet=?").get(id, wallet) as { data: string } | undefined;
  if (!row) throw new HttpError(404, "Payment not found.");
  const payment = JSON.parse(row.data);
  if (!payment.id) throw new HttpError(409, "Payment status is unknown.");
  if (payment.tare_sandbox === 0) throw new HttpError(403, "Real payments cannot be completed with test funds.");
  let idempotency = randomUUID();
  // Vibed's sandbox can briefly fail to find a newly created payment.
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await vibed<any>(`/sandbox/payments/${encodeURIComponent(payment.id)}/pay`, { method: "POST", idempotency });
      const paid = result.payment ?? result;
      if (paid?.id === payment.id && paid.status) {
        db().prepare("UPDATE card_payments SET data=? WHERE id=? AND wallet=?").run(JSON.stringify({ ...payment, ...paid }), id, wallet);
      }
      return result;
    } catch (error) {
      const missing = error instanceof HttpError && error.message === "Vibed: No such payment on this account.";
      if (!missing || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 4000)));
      try {
        const fresh = await vibed<any>("/payments/" + encodeURIComponent(payment.id));
        const current = fresh.payment ?? fresh;
        if (current?.id === payment.id && current.status && current.status !== "waiting") {
          db().prepare("UPDATE card_payments SET data=? WHERE id=? AND wallet=?").run(JSON.stringify({ ...payment, ...current }), id, wallet);
          return fresh;
        }
      } catch { /* retry the sandbox payment below */ }
      // The previous request was rejected because the payment was not found.
      idempotency = randomUUID();
    }
  }
}
