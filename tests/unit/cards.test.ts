import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCardPayment, listCards, sandboxPay } from "../../src/lib/server/cards";
import { withNetwork } from "../../src/lib/server/network";
import { cardNotifications, processWebhook } from "../../src/lib/server/webhooks";
import type { Network } from "../../src/lib/network";

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tare-cards-")), "test.sqlite");
const wallet = "B9StWa8bZiJURAiCpV4YF5SV3rKktVtu2Hwsph6WTstd";
let calls: { url: string; key: string | null }[] = [];
let livemode: boolean | undefined;

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const key = new Headers(init?.headers).get("authorization");
  if (!url.endsWith("/pricing")) calls.push({ url, key });
  const id = key?.includes("live") ? "live-payment" : "test-payment";
  const body = url.endsWith("/pricing") ? { topup_min_usd: 9, online_card: { topup_min_usd: 5 } }
    : url.includes("/cards?") ? { data: [] } : { id, status: "waiting", livemode: livemode ?? key?.includes("live") };
  return Response.json(body);
}) as typeof fetch;

const pay = (net: Network, owner = wallet) => {
  const requestId = randomUUID();
  return withNetwork(net, () => createCardPayment(owner, { type: "card", cardType: "online", amount: 10, requestId })).then(() => requestId);
};

beforeEach(() => {
  calls = []; livemode = undefined;
  process.env.VIBED_API_KEY = "vbd_test_a";
  process.env.VIBED_LIVE_API_KEY = "vbd_live_b";
  process.env.ENABLE_MAINNET_TRADING = "true";
});

test("each network uses its own key and shows only its own payments", async () => {
  await pay("devnet");
  const live = await pay("mainnet");
  assert.deepEqual(calls.map(c => c.key), ["Bearer vbd_test_a", "Bearer vbd_live_b"]);
  assert.deepEqual((await withNetwork("devnet", () => listCards(wallet))).payments.map(p => p.id), ["test-payment"]);
  assert.deepEqual((await withNetwork("mainnet", () => listCards(wallet))).payments.map(p => p.id), ["live-payment"]);
  await assert.rejects(withNetwork("mainnet", () => sandboxPay(wallet, live)), /only available on devnet/);
  await assert.rejects(withNetwork("devnet", () => sandboxPay(wallet, live)), /cannot be completed with test funds/);
});

test("a key for the wrong network is never used", async () => {
  process.env.VIBED_API_KEY = "vbd_live_b";
  process.env.VIBED_LIVE_API_KEY = "vbd_test_a";
  await assert.rejects(pay("devnet"), /not configured/);
  await assert.rejects(pay("mainnet"), /not available/);
  assert.equal(calls.length, 0);
});

test("real cards need mainnet trading, and mismatched payments are rejected", async () => {
  process.env.ENABLE_MAINNET_TRADING = "false";
  await assert.rejects(pay("mainnet"), /not enabled/);
  process.env.ENABLE_MAINNET_TRADING = "true";
  livemode = false;
  await assert.rejects(pay("mainnet"), /wrong network/);
});

test("card updates appear only on the network they belong to", () => {
  processWebhook({ id: "1", type: "payment.failed", data: { payment: { id: "live-payment", client_ref: wallet } } });
  assert.equal(withNetwork("mainnet", () => cardNotifications(wallet, false)).length, 1);
  assert.equal(cardNotifications(wallet, true).length, 0);
});

test("a card update that arrives before its card ID is saved stays on its own network", async () => {
  const other = "7cHw4M3wpprW2SMfe5AiJ9fFQWME4CYgbodMsMzLqxJz";
  const update = (id: string) => processWebhook({ id, type: "card.transaction", data: { client_ref: other, card_id: "not-saved-yet" } });
  const counts = () => [cardNotifications(other, true).length, cardNotifications(other, false).length];
  await pay("devnet", other);
  update("2");
  assert.deepEqual(counts(), [1, 0]);
  // With an open payment on each network the card could be either, so the update shows on both.
  await pay("mainnet", other);
  update("3");
  assert.deepEqual(counts(), [2, 1]);
});
