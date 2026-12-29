"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, isAddress, money } from "@/lib/format";
import { reserveAmount, reservePlan, type ReserveData } from "@/lib/reserve-plan";
import { STABLES, USDC } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { useSession } from "./session";
import { ErrorBox, explorer, Modal, Row, sleep, useResource } from "./ui";

export function PostSale({ signature }: { signature: string | null }) {
  const { wallet, ledger, portfolio, network, session, signTransaction, refresh, setNetworkLocked } = useSession();
  const reserves = useResource<ReserveData>(wallet ? `reserves?cluster=${network}&wallet=${wallet}&sale=${signature ?? ""}` : null);
  const [destination, setDestination] = useState<string | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const [review, setReview] = useState<{ destination: string; amount: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferred, setTransferred] = useState<{ signature: string; status: string } | null>(null);

  const reloadReserves = reserves.reload;
  useEffect(() => {
    if (!transferred) return;
    // RPC nodes can briefly return the balance from before a confirmed transfer.
    const timers = [2000, 5000].map(ms => setTimeout(reloadReserves, ms));
    return () => timers.forEach(clearTimeout);
  }, [transferred, reloadReserves]);

  const plan = reservePlan(ledger.data, reserves.data);
  const devnet = network === "devnet";
  const cash = portfolio.data?.holdings
    .filter(h => devnet ? h.token?.referenceMint === USDC : STABLES.has(h.mint))
    .reduce((s, h) => s + (h.value ?? 0), 0) ?? 0;
  const directCash = portfolio.data?.holdings.find(h => devnet ? h.token?.referenceMint === USDC : h.mint === USDC)?.amount ?? 0;
  const sale = signature ? ledger.data?.rows.find(r => r.signature === signature) : undefined;
  const target = destination ?? reserves.data?.destination ?? "";
  const suggested = plan?.remaining != null && plan.remaining > 0 ? reserveAmount(Math.min(plan.remaining, directCash > 0 ? directCash : plan.remaining)) : "";
  // Do not round the suggested transfer above the available balance.
  const capped = plan?.remaining != null && directCash > 0 && plan.remaining > directCash
    ? (Math.floor(directCash * 100) / 100).toFixed(2) : suggested;
  const transferValue = value ?? capped;
  const spendable = plan?.remaining != null ? Math.max(0, cash - plan.remaining) : null;
  const incomplete = Boolean(ledger.data && (
    Object.values(ledger.data.years).some(y => y.incomplete > 0) ||
    (!devnet && ledger.data.sync.started && !ledger.data.sync.complete)
  ));
  const pending = (reserves.data?.pendingUsd ?? 0) > 0;

  async function transfer() {
    if (!review) return;
    setBusy(true); setError(null); setNetworkLocked(true);
    try {
      const built = await api<{ id: string; transaction: string }>("reserves/build", {
        cluster: network, destination: review.destination, asset: "USDC", amount: review.amount,
      });
      const signed = await signTransaction(built.transaction, network);
      const submitted = await api<{ signature: string; warning?: string }>("reserves/submit", { id: built.id, transaction: signed });
      setReview(null);
      setTransferred({ signature: submitted.signature, status: "pending" });
      for (let i = 0; i < 15; i++) {
        // The transfer is already submitted, so a failed status check must not look like a failed transfer.
        const s = await api<{ status: string }>(`reserves/status?signature=${encodeURIComponent(submitted.signature)}`)
          .catch(() => ({ status: "pending" }));
        setTransferred({ signature: submitted.signature, status: s.status });
        if (s.status !== "pending") break;
        await sleep(2000);
      }
    } catch (e) {
      setError(errorMessage(e));
      setReview(null);
    } finally {
      setBusy(false); setNetworkLocked(false);
      reserves.reload(); refresh();
    }
  }

  async function check() {
    if (!transferred) return;
    try {
      const s = await api<{ status: string }>(`reserves/status?signature=${encodeURIComponent(transferred.signature)}`);
      setTransferred({ ...transferred, status: s.status });
      reserves.reload(); refresh();
    } catch (e) { setError(errorMessage(e)); }
  }

  return <section className="panel post-sale" aria-label="After your sale">
    <div className="between wrap-flex">
      <h2>What to do with your sale proceeds</h2>
      <Link className="text-link" href="/app/records">View tax records</Link>
    </div>
    <div className="two-col post-sale-grid">
      <div className="stack">
        <h3>1. Set aside money for taxes</h3>
        {sale && <dl className="rows">
          <Row label="Sale proceeds">{money(sale.valueUsd)}</Row>
          <Row label="Realized gain / loss">{money(sale.gain)}</Row>
        </dl>}
        {ledger.loading || reserves.loading ? <p className="muted" role="status">Calculating your tax reserve…</p> :
          !plan ? <p className="muted">Choose your tax profile using the tax settings button at the top of the page to calculate your reserve.</p> :
          reserves.data ? <dl className="rows">
            <Row label="Unpaid estimated taxes">{money(plan.unpaid)}</Row>
            <Row label="Already in your tax reserve">{money(plan.reserved)}</Row>
            <Row label="Still to set aside" total>{money(plan.remaining)}</Row>
          </dl> : null}
        {incomplete && <p className="muted small">Some of your tax records are incomplete. <Link className="text-link" href="/app/records">Review your records</Link> to improve this estimate.</p>}
        {transferred && <div className={`notice ${transferred.status === "confirmed" ? "success" : transferred.status === "failed" ? "error" : ""}`} role="status">
          <div>{transferred.status === "confirmed" ? "Tax reserve transfer confirmed." :
            transferred.status === "failed" ? "Tax reserve transfer failed on Solana." : "Tax reserve transfer submitted."}
            {" "}<a href={explorer(transferred.signature, network)} target="_blank" rel="noreferrer">View reserve transaction</a>
            {transferred.status === "pending" && !busy && <> <button className="text-button" onClick={() => void check()}>Check status</button></>}
          </div>
        </div>}
        {plan?.remaining != null && plan.remaining >= 0.01 && !transferred && <form className="stack" onSubmit={e => {
          e.preventDefault(); setError(null);
          const d = target.trim();
          if (!isAddress(d)) { setError("Enter a valid destination wallet."); return; }
          if (d === wallet) { setError("Choose a separate wallet for your tax reserve."); return; }
          if (!(Number(transferValue) > 0)) { setError("Enter a positive amount."); return; }
          setReview({ destination: d, amount: transferValue });
        }}>
          <label className="field">Reserve wallet
            <input required value={target} onChange={e => setDestination(e.target.value)} placeholder="Address of a separate wallet you control" spellCheck={false} />
          </label>
          <label className="field">Amount to reserve ({devnet ? "tUSD" : "USDC"})
            <input required inputMode="decimal" value={transferValue} onChange={e => setValue(e.target.value)} />
          </label>
          {pending && <p className="muted small">Another reserve transfer is awaiting confirmation.</p>}
          <button className="btn" disabled={busy || pending || (!devnet && !session?.tradingEnabled)}>Review reserve transfer</button>
          {!devnet && !session?.tradingEnabled && <p className="muted small">Mainnet transfers are disabled until Tare goes live.</p>}
        </form>}
        {plan?.remaining != null && plan.remaining < 0.01 && <p className="muted">Your estimated taxes are covered by your reserve or recorded tax payments.</p>}
        <Link className="text-link" href="/app/reserves">Open tax reserve</Link>
        <ErrorBox error={error || reserves.error} />
      </div>
      <div className="stack">
        <h3>2. Decide what to spend</h3>
        <div className="spend-box">
          <span>Available to spend</span>
          <strong data-testid="available-to-spend">{money(spendable)}</strong>
          <small>{portfolio.data ? `${money(cash)} in ${devnet ? "tUSD" : "USDC and USDT"}` : "Loading wallet balance…"}
            {plan?.remaining != null ? `, less ${money(plan.remaining)} still needed for taxes.` : ""}</small>
        </div>
        <p className="muted">Keep the rest in your wallet, or load part of it onto a Tare virtual card provided by Vibed.</p>
        {spendable != null && spendable > 0 ?
          <Link className="btn secondary" href={`/app/cards?amount=${(Math.floor(spendable * 100) / 100).toFixed(2)}`}>Fund a virtual card</Link> :
          <Link className="btn secondary" href="/app/cards">View virtual cards</Link>}
        <p className="muted small">Every transfer is optional and requires your approval.</p>
      </div>
    </div>
    {review && <Modal title="Review reserve transfer" onClose={() => { if (!busy) setReview(null); }}>
      <dl className="rows">
        <Row label="Amount">{review.amount} {devnet ? "tUSD" : "USDC"}</Row>
        <Row label="Destination"><span className="break">{review.destination}</span></Row>
        <Row label="Network">{devnet ? "Solana devnet — test funds" : "Solana mainnet"}</Row>
      </dl>
      <p className="muted small">Check that you control the destination wallet. Blockchain transactions cannot be reversed.</p>
      <button className="btn full" disabled={busy} onClick={() => void transfer()}>{busy ? "Waiting for wallet and confirmation…" : "Approve in wallet"}</button>
    </Modal>}
  </section>;
}
