"use client";

import { useState } from "react";
import { demoLoad, DEMO_PURCHASES, type DemoCard, type DemoPurchase, type DemoResult } from "@/lib/demo";
import { exampleTax } from "@/lib/example";
import { api, money } from "@/lib/format";
import type { CardFee } from "@/lib/spend";
import { errorMessage } from "@/lib/wallets";
import { ErrorBox, useResource } from "./ui";

type Action = "coffee" | "flight" | "tax" | "freeze" | "unfreeze";

function outcome(action: Action, purchase?: DemoPurchase) {
  if (action === "freeze") return "Frozen. Every new payment will be declined.";
  if (action === "unfreeze") return "The card is active again.";
  if (purchase?.approved) return `Approved. ${money(purchase.amount)} spent, and the tax money hasn't moved.`;
  if (/frozen/i.test(purchase?.reason ?? "")) return "Declined, because the card is frozen.";
  return action === "tax" ? `Declined. The ${money(exampleTax)} for tax was never on the card, so it can't be spent.` : "Declined. There isn't enough money on the card.";
}

/** Lends the visitor a test card from Vibed's sandbox, so anyone can try one without a wallet. */
export function CardDemo() {
  const prices = useResource<{ online_card: CardFee & { card_issue_usd: number } }>("cards/pricing");
  const [token, setToken] = useState<string | null>(null);
  const [card, setCard] = useState<DemoCard | null>(null);
  const [purchases, setPurchases] = useState<DemoPurchase[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<Action | "start" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = prices.data ? demoLoad(prices.data.online_card) : null;

  async function run(name: Action | "start", task: () => Promise<void>) {
    setBusy(name); setError(null);
    try { await task(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  const start = () => run("start", async () => {
    const result = await api<{ token: string; card: DemoCard }>("demo/card", {});
    setToken(result.token); setCard(result.card); setPurchases([]);
    setStatus(`Your test card is ready. ${money(exampleTax)} stays in the wallet for tax.`);
  });
  const act = (action: Action) => run(action, async () => {
    setStatus("");
    const result = await api<DemoResult>("demo/action", { token, action });
    setCard(card => card && { ...card, ...result.card });
    if (result.purchase) setPurchases(list => [result.purchase!, ...list].slice(0, 4));
    setStatus(outcome(action, result.purchase));
  });

  return <div className="demo" id="card-demo" role="region" aria-label="Virtual card demo">
    <div className="bankcard"><div className="between"><strong className="wordmark">tare</strong><span>Test card</span></div>
      <div><span>{card ? "Available balance" : "Safe to load"}</span><div className="card-balance" data-testid="demo-balance">{money(card ? card.balance : load)}</div></div>
      <div className="between"><span>{card ? `Ending in ${card.last4 ?? "—"}` : "Example wallet"}</span><span>{card ? (card.frozen ? "Frozen" : "Active") : "Powered by Vibed"}</span></div>
    </div>
    {!card ? <>
      <button type="button" className="btn full" disabled={busy != null} onClick={() => void start()}>{busy ? "Loading your test card…" : "Load a test card"}</button>
      <p className="muted small">This uses a test card from Vibed. You don&apos;t need a wallet, and no real money is involved.</p>
    </> : <>
      <p className="demo-status" role="status">{busy ? "Checking with the card…" : status}</p>
      <div className="demo-buttons">
        <button type="button" className="btn secondary" disabled={busy != null} onClick={() => void act("coffee")}>Buy a coffee, {money(DEMO_PURCHASES.coffee.amount)}</button>
        <button type="button" className="btn secondary" disabled={busy != null} onClick={() => void act("flight")}>Book a flight, {money(DEMO_PURCHASES.flight.amount)}</button>
        <button type="button" className="btn" disabled={busy != null} onClick={() => void act("tax")}>Spend the tax money too</button>
        <button type="button" className="btn secondary" disabled={busy != null} onClick={() => void act(card.frozen ? "unfreeze" : "freeze")}>{card.frozen ? "Unfreeze card" : "Freeze card"}</button>
      </div>
      {purchases.length > 0 && <ul className="demo-list" aria-label="Test card transactions">{purchases.map(p => <li key={p.id}>
        <span>{p.merchant}<small className={p.approved ? "muted" : "loss"}>{p.approved ? "Approved" : `Declined: ${(p.reason ?? "not approved").toLowerCase()}`}</small></span>
        <strong>{money(p.amount)}</strong></li>)}</ul>}
      <div><button type="button" className="text-button small" disabled={busy != null} onClick={() => { setCard(null); setToken(null); setError(null); }}>Start again</button></div>
    </>}
    <ErrorBox error={error} />
  </div>;
}
