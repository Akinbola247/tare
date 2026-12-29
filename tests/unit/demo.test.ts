import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { cardTotal } from "../../src/lib/spend";
import { demoLoad } from "../../src/lib/demo";
import { exampleBalance, exampleTax } from "../../src/lib/example";
import { demoAction, startDemo, warmDemo } from "../../src/lib/server/demo";
import { withNetwork } from "../../src/lib/server/network";

const fee = { card_issue_usd: 10.05, topup_fee_percent: 3.8, topup_fixed_fee_usd: 0.1, topup_min_usd: 5 };
const target = demoLoad(fee);
process.env.VIBED_API_KEY = "vbd_test_a";
process.env.VIBED_LIVE_API_KEY = "vbd_live_b";

// A small copy of Vibed's test system.
interface Fake { id: string; client_ref: string; status: string; last4: string; balance_usd: number }
const cards: Fake[] = [];
const payments = new Map<string, { amount_usd: number; card_id?: string; client_ref: string }>();
const keys = new Set<string | null>();
let active = 0, overlapped = false, lose = 0;

function respond(url: string, init?: RequestInit) {
  const path = url.split("/api/v1")[1], body = init?.body ? JSON.parse(String(init.body)) : {};
  const card = cards.find(c => path.includes(`/cards/${c.id}`));
  if (path === "/payments") {
    const id = "pay_test_" + payments.size;
    payments.set(id, body);
    return Response.json({ id, livemode: false });
  }
  if (path.endsWith("/pay")) {
    if (lose-- > 0) return Response.json({ error: { message: "No such payment on this account." } }, { status: 404 });
    const p = payments.get(path.split("/")[3])!;
    let loaded = cards.find(c => c.id === p.card_id);
    if (loaded) loaded.balance_usd += p.amount_usd;
    else cards.push(loaded = { id: "card_test_" + cards.length, client_ref: p.client_ref, status: "active", last4: "4242", balance_usd: p.amount_usd });
    return Response.json({ status: "completed", card_id: loaded.id });
  }
  if (path.startsWith("/cards?")) return Response.json({ data: cards });
  if (path.endsWith("/transactions")) {
    const reason = card!.status === "frozen" ? "Card frozen" : body.amount_usd > card!.balance_usd ? "Insufficient funds" : null;
    if (!reason) card!.balance_usd = Math.round((card!.balance_usd - body.amount_usd) * 100) / 100;
    return Response.json({ transaction: { id: "tx", status: reason ? "declined" : "success", decline_reason: reason }, balance_usd: card!.balance_usd });
  }
  if (path.endsWith("freeze")) card!.status = path.endsWith("unfreeze") ? "active" : "frozen";
  return Response.json(card);
}

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/pricing")) return Response.json({ online_card: fee });
  keys.add(new Headers(init?.headers).get("authorization"));
  if (active++) overlapped = true;
  await new Promise(resolve => setTimeout(resolve, 1));
  active--;
  return respond(url, init);
}) as typeof fetch;

const settle = () => new Promise(resolve => setTimeout(resolve, 60));
beforeEach(settle);

test("the demo card holds only what is safe to spend, so the tax money is declined", async () => {
  // Mainnet is the default network, but the demo must still use the test key.
  const { token, card } = await withNetwork("mainnet", startDemo);
  assert.equal(card.balance, target);
  assert.ok(cardTotal(card.balance, fee, fee.card_issue_usd) <= exampleBalance - exampleTax);
  const coffee = await demoAction({ token, action: "coffee" });
  assert.equal(coffee.purchase?.approved, true);
  const tax = await demoAction({ token, action: "tax" });
  assert.equal(tax.purchase?.approved, false);
  assert.equal(tax.card.balance, coffee.card.balance);
  await demoAction({ token, action: "freeze" });
  assert.equal((await demoAction({ token, action: "flight" })).purchase?.reason, "Card frozen");
  assert.deepEqual([...keys], ["Bearer vbd_test_a"]);
  await assert.rejects(demoAction({ token: "made-up", action: "freeze" }), /Start again/);
});

test("visitors never share a card, and the number of cards stays limited", async () => {
  const visits = await Promise.all(Array.from({ length: 4 }, startDemo));
  while (visits.length < 9) { await settle(); visits.push(await startDemo()); }
  for (const { token } of visits) await demoAction({ token, action: "coffee" });
  assert.equal(cards.filter(c => c.balance_usd < target).length, 10);
  await assert.rejects(startDemo(), /in use/);
  assert.equal(cards.length, 10);
  assert.equal(overlapped, false);
});

test("a used card is unfrozen and refilled for the next visitor", async t => {
  const real = Date.now();
  t.mock.method(Date, "now", () => real + 11 * 60000);
  cards[0].status = "frozen";
  cards[1].balance_usd = target - 1;
  cards[2].balance_usd = target + 3;
  lose = 3;
  for (let i = 0; i < 3; i++) { await warmDemo(); assert.deepEqual((await startDemo()).card, { last4: "4242", balance: target, frozen: false }); await settle(); }
  assert.equal(cards.length, 10);
  assert.ok(cards.slice(0, 3).every(c => c.status === "active" && c.balance_usd === target));
});
