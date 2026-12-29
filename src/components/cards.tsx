"use client";

/* eslint-disable @next/next/no-img-element, @typescript-eslint/no-explicit-any */
import { useState } from "react";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
const subscribeLocation = () => () => {};
import { reservePlan, type ReserveData } from "@/lib/reserve-plan";
import { api, money } from "@/lib/format";
import { cardTotal, largestLoad, safeToSpend } from "@/lib/spend";
import { STABLES, USDC } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { CardDemo } from "./card-demo";
import { useSession } from "./session";
import { ErrorBox, Loading, Modal, PageHead, Row, safeUrl, useResource } from "./ui";

type Any = any;
interface Card {
  id: string; status: string; type: string | null; last4: string | null; balance: number | null;
  frozen: boolean; activationPending: boolean; stale: boolean;
}
interface Pricing {
  card_issue_usd: number; topup_fee_percent: number; topup_fixed_fee_usd: number; topup_min_usd: number;
  online_card: { card_issue_usd: number; topup_fee_percent: number; topup_fixed_fee_usd: number; topup_min_usd: number };
}

function Details({ data }: { data: Any }) {
  if (data == null) return null;
  if (typeof data !== "object") return <>{String(data)}</>;
  if (Array.isArray(data)) return data.length ? <div className="stack">{data.map((d, i) => <div className="detail-item" key={i}><Details data={d} /></div>)}</div> :
    <p className="muted">No entries yet.</p>;
  return <dl className="rows">{Object.entries(data).filter(([, v]) => v != null).map(([k, v]) => {
    const url = safeUrl(v);
    return <Row key={k} label={k.replaceAll("_", " ").replace(/^./, c => c.toUpperCase())}>
      {url ? <a href={url} target="_blank" rel="noreferrer">Open secure link</a> :
        typeof v === "object" ? <Details data={v} /> : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}
    </Row>;
  })}</dl>;
}

export function Cards() {
  const { wallet, session, openConnect, portfolio, ledger, network, setNetwork } = useSession();
  const prices = useResource<Pricing>("cards/pricing");
  const cards = useResource<{ configured: boolean; cards: Card[]; payments: Any[]; notifications?: { id: string; message: string; created: number }[] }>(
    wallet && session?.cards[network] ? `cards?wallet=${wallet}&network=${network}` : null, 15000);
  const [type, setType] = useState<"online" | "standard">("online");
  const [target, setTarget] = useState("");
  const [typed, setValue] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [detail, setDetail] = useState<{ title: string; data: Any; qr?: string } | null>(null);

  // Other pages link here with the amount that is safe to spend.
  const linked = useSyncExternalStore(subscribeLocation, () => new URLSearchParams(window.location.search).get("amount"), () => null);
  const fromSale = linked != null;
  const [targetTouched, setTargetTouched] = useState(false);
  const existingCard = fromSale && !targetTouched ? cards.data?.cards.find(c => !c.frozen) : undefined;
  const selected = existingCard ?? cards.data?.cards.find(c => c.id === target);
  const effectiveType = selected ? (selected.type === "online" ? "online" : "standard") : type;
  const p = prices.data;
  const fee = p ? (effectiveType === "online" ? p.online_card : p) : null;
  const issue = p && !selected ? (effectiveType === "online" ? p.online_card.card_issue_usd : p.card_issue_usd) : 0;
  const minimum = fee ? (!selected && effectiveType === "standard" ? 10 : fee.topup_min_usd) : 0;
  const linkedLoad = fee && Number(linked) > 0 ? largestLoad(Number(linked), fee, issue) : 0;
  const value = typed ?? (linkedLoad >= minimum && linkedLoad > 0 ? linkedLoad.toFixed(2) : "10");
  const n = Number(value);
  const total = fee && Number.isFinite(n) ? cardTotal(n, fee, issue) : null;
  const stable = portfolio.data?.holdings.filter(h => network === "devnet" ? h.token?.referenceMint === USDC : STABLES.has(h.mint)).reduce((s, h) => s + (h.value ?? 0), 0) ?? 0;
  const reserves = useResource<ReserveData>(wallet ? `reserves?cluster=${network}&wallet=${wallet}` : null);
  const plan = reservePlan(ledger.data, reserves.data);
  const reserve = plan?.remaining ?? null;
  // On mainnet, missing history would hide tax that is owed.
  const historyComplete = network === "devnet" || Boolean(ledger.data?.sync.complete);
  const spendable = reserve != null && portfolio.data && historyComplete ? safeToSpend(stable, reserve) : null;
  const loadable = fee && spendable != null ? largestLoad(spendable, fee, issue) : 0;
  const sandbox = network === "devnet", other = sandbox ? "mainnet" : "devnet";
  const available = Boolean(session?.cards[network]);
  const enabled = available && Boolean(sandbox || session?.tradingEnabled);
  const refund = !sandbox && cards.data?.payments.find(p => ["failed", "underpaid"].includes(p.status));

  async function action(card: Card, name: string) {
    setBusy(true); setError(null);
    try {
      const data = await api<Any>("cards/action", { id: card.id, action: name });
      if (name === "freeze" || name === "unfreeze") { cards.reload(); return; }
      const c = data.card ?? data;
      let shown = data;
      if (name === "reveal") {
        shown = Object.fromEntries(["number", "expiry", "cvv", "name", "billing_address", "details_url"]
          .filter(k => c[k] != null).map(k => [k, c[k]]));
      }
      let qr: string | undefined;
      if (name === "wallet" && safeUrl(data.wallet_link)) {
        const QRCode = await import("qrcode");
        qr = await QRCode.toDataURL(data.wallet_link, { width: 280, margin: 2 });
      }
      const titles: Record<string, string> = {
        reveal: "Virtual card details", transactions: "Virtual card transactions",
        codes: "Verification codes", wallet: "Add to Apple Pay or Google Pay",
      };
      setDetail({ title: titles[name] || "Virtual card", data: shown, qr });
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  async function create() {
    setBusy(true); setError(null);
    try {
      await api("cards/payment", {
        type: selected ? "topup" : "card", ...(selected ? { cardId: selected.id } : {}),
        cardType: effectiveType, amount: n, requestId,
        ...(!selected && phone ? { phone } : {}), ...(!selected && email ? { email } : {}),
      });
      setReview(false); cards.reload();
    } catch (e) { setError(errorMessage(e)); setReview(false); cards.reload(); }
    finally { setBusy(false); }
  }

  return <>
    <PageHead title="Virtual card" description="Spend what's yours, and leave the money you need for tax.">
      {cards.data && <button className="btn secondary" onClick={cards.reload}><RefreshCw size={16} />Refresh</button>}
    </PageHead>
    {session && !available && <div className="notice"><div>{sandbox ? "Test virtual cards" : "Real virtual cards"} are not available yet. Current pricing is shown below.
      {session.cards[other] && <> <button type="button" className="text-button" onClick={() => setNetwork(other)}>{sandbox ? "Use a real card on mainnet" : "Try a test card on devnet"}</button></>}</div></div>}
    {available && sandbox && <div className="notice">These are test cards with test funds. They can&apos;t be used in shops.</div>}
    {wallet && available && enabled && !sandbox && <div className="notice">These are real cards paid for with real USDC.</div>}
    {available && !enabled && <div className="notice">New real virtual cards and top-ups are paused. You can still manage your existing cards.</div>}
    {refund && <div className="notice"><div>{refund.status === "failed" ? "A card payment arrived, but the card could not be loaded." : "A card payment was less than the amount due, so the card was not loaded."} Your
      USDC is in Tare&apos;s account with Vibed. If it hasn&apos;t been returned to you yet, {session?.supportEmail
        ? <>email <a className="text-link" href={`mailto:${session.supportEmail}`}>{session.supportEmail}</a> with payment ID {refund.id}.</> : <>keep payment ID {refund.id} for your refund request.</>}</div></div>}
    {session && !wallet ? <section className="panel demo-panel">
      <div><h2>Try it without a wallet</h2>
        <p className="muted">Load a test card with an example wallet&apos;s money, spend from it, then try to spend the tax money too.</p>
        <p className="muted">Connect your own wallet to see what&apos;s yours to spend and get a real card.</p>
        <button className="btn" onClick={openConnect}>Connect your wallet</button></div>
      <CardDemo />
    </section> : <section className="spend-hero" aria-label="Safe to spend">
      <div><span>Safe to spend</span><strong data-testid="safe-to-spend">{money(spendable)}</strong>
        <small>{!wallet ? "Loading…" :
          portfolio.error || ledger.error || reserves.error ? "Some of your data could not be loaded. Refresh the page to try again." :
          !ledger.data || !portfolio.data || !reserves.data ? "Working it out…" :
          !plan ? "Set your tax rate at the top of the page to see this." :
          !historyComplete ? <><Link className="text-link" href="/app/records">Import your full wallet history</Link> so no tax is missed.</> :
          "This is an estimate based on your tax records."}</small></div>
      <dl className="rows">
        <Row label={network === "devnet" ? "Test dollars (tUSD) in your wallet" : "USDC and USDT in your wallet"}>{wallet && portfolio.data ? money(stable) : "—"}</Row>
        <Row label="Estimated tax still to set aside">{reserve ? `−${money(reserve)}` : money(reserve)}</Row>
        <Row label="Yours to spend" total>{money(spendable)}</Row>
      </dl>
      {enabled && loadable >= minimum && loadable > 0 ? <button className="btn light" onClick={() => {
          setValue(loadable.toFixed(2)); document.getElementById("card-funding")?.scrollIntoView({ behavior: "smooth" });
        }}>Load up to {money(loadable)}</button> :
        spendable != null && fee ? <small>{`The smallest ${selected ? "top-up" : "new card"} costs ${money(cardTotal(minimum, fee, issue))} including fees.`}</small> : null}
    </section>}
    <ErrorBox error={error || cards.error} />
    {cards.loading && <Loading text="Loading your virtual cards…" />}
    {Boolean(cards.data?.cards.length) && <div className="cards-grid">{cards.data!.cards.map(c => <section className="panel" key={c.id}>
      <div className="bankcard"><div className="between"><strong className="wordmark">tare</strong><span>Virtual card</span></div>
        <div><span>Available balance</span><div className="card-balance">{c.balance == null ? "—" : money(Number(c.balance))}</div></div>
        <div className="between"><span>{c.last4 ? `Ending in ${c.last4}` : "Switching on"}</span><span>{c.frozen ? "Frozen" : c.status}</span></div>
      </div>
      {c.stale && <p className="muted small">The card provider returned a previously recorded balance.</p>}
      <div className="actions card-actions">
        <button className="btn" disabled={busy || c.frozen || !enabled} onClick={() => { setTargetTouched(true); setTarget(c.id); document.getElementById("card-funding")?.scrollIntoView({ behavior: "smooth" }); }}>Add money</button>
        <button className="btn secondary" disabled={busy || c.activationPending} onClick={() => void action(c, "reveal")}>Show details</button>
        <button className="btn secondary" disabled={busy} onClick={() => void action(c, c.frozen ? "unfreeze" : "freeze")}>{c.frozen ? "Unfreeze" : "Freeze"}</button>
        <button className="btn secondary" disabled={busy} onClick={() => void action(c, "transactions")}>Transactions</button>
        <button className="btn secondary" disabled={busy || c.activationPending} onClick={() => void action(c, "codes")}>Verification codes</button>
        {c.type === "standard" && <button className="btn secondary" disabled={busy || c.activationPending} onClick={() => void action(c, "wallet")}>Add to mobile wallet</button>}
      </div>
    </section>)}</div>}

    <div className="two-col" id="card-funding">
      <section className="panel">
        <h2>{selected ? "Add money to your virtual card" : "Get a virtual card"}</h2>
        <form className="stack" onSubmit={e => {
          e.preventDefault(); setError(null);
          if (!wallet) { openConnect(); return; }
          if (!Number.isFinite(n) || n < minimum) { setError(`Enter at least $${minimum}.`); return; }
          setRequestId(crypto.randomUUID()); setReview(true);
        }}>
          {Boolean(cards.data?.cards.length) && <label className="field">Fund
            <select value={selected?.id ?? target} onChange={e => { setTargetTouched(true); setTarget(e.target.value); }}><option value="">New virtual card</option>
              {cards.data!.cards.map(c => <option key={c.id} value={c.id}>Virtual card {c.last4 ? `ending in ${c.last4}` : c.id}</option>)}</select>
          </label>}
          {!selected && <label className="field">Virtual card type
            <select value={type} onChange={e => setType(e.target.value as "online" | "standard")}>
              <option value="online">Online shopping</option><option value="standard">Standard — Apple Pay and Google Pay</option>
            </select>
          </label>}
          <label className="field">Amount to load (USD)
            <input type="number" required min={minimum} max={10000} step="0.01" value={value} onChange={e => setValue(e.target.value)} />
          </label>
          {!selected && type === "standard" && <label className="field">Mobile number
            <input type="tel" required placeholder="+14155550123" pattern="\+[1-9][0-9]{6,14}" value={phone} onChange={e => setPhone(e.target.value)} /></label>}
          {!selected && <label className="field">Email (optional)<input type="email" value={email} onChange={e => setEmail(e.target.value)} /></label>}
          <ErrorBox error={prices.error} retry={prices.reload} />
          {fee && <dl className="rows">
            {!selected && <Row label="One-time issuance fee">{money(issue)}</Row>}
            <Row label="Top-up fee">{fee.topup_fee_percent}%{fee.topup_fixed_fee_usd ? ` + ${money(fee.topup_fixed_fee_usd)}` : ""}</Row>
            <Row label="Estimated total" total>{money(total)}</Row>
          </dl>}
          {wallet && reserve != null && reserve > 0 && total != null && stable - total < reserve &&
            <div className="notice">This payment would use money you still need to set aside for taxes. You still need to reserve {money(reserve)}.</div>}
          {wallet && plan && !reserves.data && <div className="notice">Your tax reserve could not be loaded yet. Check your tax reserve before funding the card.</div>}
          <button className="btn full" disabled={busy || !enabled || !p}>{wallet ? "Review payment" : "Connect wallet"}</button>
          {!wallet && !enabled && <button type="button" className="btn secondary full" onClick={openConnect}>Connect wallet</button>}
          <p className="muted small">Vibed issues the virtual card and provides the final USDC payment amount at checkout.</p>
        </form>
      </section>
      <section className="panel">
        <h2>Keep your tax reserve separate</h2>
        <p className="muted">Tare estimates how much to set aside from your recorded gains. You decide how much to spend and how much to keep.</p>
          {wallet && <dl className="rows">
            <Row label="Unpaid estimated taxes">{money(plan?.unpaid)}</Row>
            <Row label="Already in your tax reserve">{money(plan?.reserved)}</Row>
            <Row label="Still to set aside" total>{money(reserve)}</Row>
          </dl>}
          {wallet && <Link className="text-link" href="/app/reserves">Manage tax reserve</Link>}
          <ErrorBox error={reserves.error} retry={reserves.reload} />
        <p className="muted small">Virtual cards are prepaid. Funds loaded onto a virtual card cannot currently be withdrawn back to your wallet through Tare.</p>
      </section>
    </div>

    {Boolean(cards.data?.payments.length) && <section className="panel">
      <h2>Virtual card payments</h2>
      <div className="table-wrap"><table><thead><tr><th>Date</th><th>Loaded amount</th><th>Payment</th><th>Status</th><th className="right">Action</th></tr></thead>
        <tbody>{cards.data!.payments.map(payment => <tr key={payment.requestId}>
          <td>{new Date(payment.created).toLocaleDateString("en-GB")}</td><td>{money(Number(payment.amount_usd))}</td>
          <td>{payment.pay_amount != null ? `${payment.pay_amount} USDC` : "—"}</td><td>{payment.status}</td>
          <td className="right"><div className="actions end">
            {!sandbox && payment.status === "waiting" && safeUrl(payment.checkout_url) && <a className="btn small-btn" href={safeUrl(payment.checkout_url)} target="_blank" rel="noreferrer">Pay with USDC</a>}
            {sandbox && payment.status === "waiting" && <button className="btn secondary small-btn" disabled={busy} onClick={async () => {
              setBusy(true); setError(null);
              try { await api("cards/sandbox-pay", { id: payment.requestId }); cards.reload(); }
              catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
            }}>Pay with test funds</button>}
          </div></td>
        </tr>)}</tbody>
      </table></div>
    </section>}

    {Boolean(cards.data?.notifications?.length) && <section className="panel">
      <h2>Virtual card updates</h2>
      <dl className="rows">{cards.data!.notifications!.map(n =>
        <Row key={n.id} label={new Date(n.created).toLocaleString("en-GB")}>{n.message}</Row>)}</dl>
    </section>}

    {review && <Modal title="Review virtual card payment" onClose={() => { if (!busy) setReview(false); }}>
      <dl className="rows"><Row label="Amount loaded">{money(n)}</Row><Row label="Estimated total">{money(total)}</Row></dl>
      <p className="muted">{sandbox ? "This uses test funds. No real money is involved."
        : "This creates a Vibed checkout link that lasts 24 hours. Nothing is charged until you send the USDC, and money loaded onto a card can't be moved back to your wallet."}</p>
      {!sandbox && !selected && <p className="muted">A new card can take up to 10 minutes to switch on after you pay.</p>}
      <button className="btn full" disabled={busy} onClick={() => void create()}>{busy ? "Creating payment…" : "Create payment"}</button>
    </Modal>}
    {detail && <Modal title={detail.title} onClose={() => setDetail(null)}>
      {detail.qr && <img className="qr" src={detail.qr} alt="Scan to add your virtual card to your mobile wallet" />}
      <Details data={detail.data} />
    </Modal>}
  </>;
}
