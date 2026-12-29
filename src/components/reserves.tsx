"use client";

import Link from "next/link";
import { useState } from "react";
import { reserveAmount, reservePlan, type ReserveData } from "@/lib/reserve-plan";
import { countryOf, yearLabel } from "@/lib/tax";
import { amount, api, date, isAddress, money, short } from "@/lib/format";
import { SOL, USDC } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { ConnectPrompt, useSession } from "./session";
import { DevnetFunds } from "./devnet";
import { ErrorBox, explorer, Loading, Modal, PageHead, Row, sleep, useResource } from "./ui";

export function Reserves() {
  const { wallet, session, ledger, portfolio, signTransaction, refresh, network: cluster, setNetwork, setNetworkLocked } = useSession();
  const [asset, setAsset] = useState<"SOL" | "USDC">("USDC");
  const [destinationInput, setDestination] = useState<string | null>(null);
  const [valueInput, setValue] = useState<string | null>(null);
  const [paidYear, setPaidYear] = useState<string | null>(null);
  const [paidAmount, setPaidAmount] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const data = useResource<ReserveData>(wallet ? `reserves?cluster=${cluster}&wallet=${wallet}` : null);
  const plan = reservePlan(ledger.data, data.data);
  const tax = plan?.remaining ?? null;
  const destination = destinationInput ?? data.data?.destination ?? "";
  const suggested = tax != null && tax >= 0.01 ? (() => {
    if (asset === "USDC") return reserveAmount(tax);
    const sol = portfolio.data?.holdings.find(h => h.mint === SOL)?.token?.price;
    return sol ? (tax / sol).toFixed(9) : "";
  })() : "";
  const value = valueInput ?? suggested;

  async function status(signature: string) {
    const result = await api<{ status: string }>(`reserves/status?signature=${encodeURIComponent(signature)}`);
    setStatuses(s => ({ ...s, [signature]: result.status }));
    return result.status;
  }

  async function transfer() {
    setBusy(true); setNetworkLocked(true); setError(null); setMessage(null);
    try {
      const built = await api<{ id: string; transaction: string }>("reserves/build", { cluster, destination: destination.trim(), asset, amount: value });
      const signed = await signTransaction(built.transaction, cluster);
      const result = await api<{ signature: string; warning?: string }>("reserves/submit", { id: built.id, transaction: signed });
      setReview(false); setValue("");
      setMessage(result.warning || "Transfer submitted. Waiting for confirmation…");
      data.reload();
      for (let i = 0; i < 15; i++) {
        // The transfer is already submitted, so a failed status check must not look like a failed transfer.
        const s = await status(result.signature).catch(() => "pending");
        if (s !== "pending") {
          setMessage(s === "confirmed" ? "Tax reserve transfer confirmed." : "Tax reserve transfer failed on Solana.");
          break;
        }
        await sleep(2000);
      }
      data.reload(); refresh();
    } catch (e) { setError(errorMessage(e)); setReview(false); }
    finally { setBusy(false); setNetworkLocked(false); }
  }

  if (!wallet) return <><PageHead title="Tax reserve" description="Optionally move money into a separate wallet that you control." /><ConnectPrompt /></>;

  return <>
    <PageHead title="Tax reserve" description="Optionally move money into a separate wallet that you control." />
    {cluster === "devnet" && <DevnetFunds />}
    <div className="stats-grid">
      <div className="stat dark-stat"><span>Still to set aside</span><strong>{money(tax)}</strong>
        {!plan && <small>Set your tax rate above</small>}</div>
      <div className="stat"><span>Unpaid estimated taxes</span><strong>{money(plan?.unpaid)}</strong><small>All recorded tax years</small></div>
      <div className="stat"><span>Already in your tax reserve</span><strong>{money(data.data?.reservedUsd)}</strong>
        {Boolean(data.data?.pendingUsd) && <small>{money(data.data?.pendingUsd)} awaiting confirmation</small>}</div>
      <div className="stat"><span>{cluster === "devnet" ? "Devnet SOL balance" : "Mainnet SOL balance"}</span><strong>{data.data ? `${amount(data.data.balance)} SOL` : "—"}</strong></div>
    </div>
    {data.data?.warnings.map(w => <div className="notice" key={w}>{w}</div>)}
    {plan?.surplus != null && plan.surplus >= 0.01 && <div className="notice">Your reserve holds {money(plan.surplus)} more than your current unpaid tax estimate. You control this money.</div>}
    {ledger.data && Object.values(ledger.data.years).some(y => y.incomplete > 0) &&
      <div className="notice"><div>Some tax records need review, so this estimate may be incomplete. <Link className="text-link" href="/app/records">Review tax records</Link></div></div>}
    <div className="two-col">
      <section className="panel">
        <h2>Move money to your reserve</h2>
        <form className="stack" onSubmit={e => {
          e.preventDefault(); setError(null);
          if (!isAddress(destination.trim())) { setError("Enter a valid destination wallet."); return; }
          if (destination.trim() === wallet) { setError("Choose a separate wallet for your tax reserve."); return; }
          if (!(Number(value) > 0)) { setError("Enter a positive amount."); return; }
          setReview(true);
        }}>
          <label className="field">Network<select value={cluster} disabled={busy} onChange={e => setNetwork(e.target.value as "devnet" | "mainnet")}><option value="devnet">Solana devnet — test funds</option><option value="mainnet">Solana mainnet</option></select></label>
          <label className="field">Destination wallet
            <input required value={destination} onChange={e => setDestination(e.target.value)} placeholder="Address of a separate wallet you control" spellCheck={false} autoComplete="off" />
          </label>
          <div className="form-grid">
            <label className="field">Asset        <select value={asset} onChange={e => { setAsset(e.target.value as "SOL" | "USDC"); setValue(null); }}>
              <option value="USDC">{cluster === "devnet" ? "tUSD" : "USDC"}</option><option value="SOL">SOL</option></select></label>
            <label className="field">Amount<input required inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} placeholder="0.00" /></label>
          </div>
          {tax != null && tax >= 0.01 && <button type="button" className="text-button align-start" onClick={() => setValue(null)}>Use suggested reserve amount</button>}
          {cluster === "mainnet" && !session?.tradingEnabled && <div className="notice">Mainnet transfers are disabled until Tare goes live.</div>}
          <button className="btn full" disabled={busy || (cluster === "mainnet" && !session?.tradingEnabled)}>{busy ? "Please wait…" : "Review transfer"}</button>
        </form>
        <ErrorBox error={error} />
        {message && <div className="notice" role="status">{message}</div>}
      </section>
      <section className="panel">
        <h2>You control your reserve</h2>
        <p className="muted">After a sale, the full proceeds arrive in your wallet. Tare does not withhold tax or transfer money automatically.</p>
        <p className="muted">If you choose to separate your tax reserve, send it to another wallet you own. Tare never takes custody of these funds.</p>
        {cluster === "devnet" && <div className="devnet-box">
          <h3>Practice on Solana devnet</h3>
          <p className="muted">Devnet transactions are recorded on a real test network. Devnet SOL has no monetary value.</p>
          <label className="field">Your devnet wallet address
            <input readOnly value={wallet} onFocus={e => e.target.select()} />
          </label>
          <div className="actions">
            <button type="button" className="btn secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(wallet); setMessage("Devnet wallet address copied."); }
              catch { setError("Could not copy the address. Select and copy it manually."); }
            }}>Copy address</button>
            <a className="btn secondary" href="https://faucet.solana.com" target="_blank" rel="noreferrer">Get devnet SOL</a>
            <button type="button" className="text-button" onClick={data.reload}>Refresh balance</button>
          </div>
        </div>}
      </section>
    </div>
    {plan && plan.years.length > 0 && <section className="panel">
      <h2>Taxes by year</h2>
      <p className="muted small">Estimated taxes remain here across years until you record that you paid them. Recording a payment only updates Tare.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Tax year</th><th className="right">Estimated tax</th><th className="right">Tax paid</th><th className="right">Unpaid</th><th className="right">Action</th></tr></thead>
        <tbody>{plan.years.map(y => <tr key={y.year}>
          <td>{yearLabel(y.year, countryOf(ledger.data?.settings))}</td>
          <td className="right">{money(y.tax)}</td>
          <td className="right">{money(y.paid)}</td>
          <td className="right">{money(y.unpaid)}</td>
          <td className="right"><button className="text-button" onClick={() => { setPaidYear(y.year); setPaidAmount(String(y.paid || y.tax.toFixed(2))); }}>Record tax paid</button></td>
        </tr>)}</tbody>
      </table></div>
    </section>}

    <section className="panel">
      <div className="between"><h2>Reserve transfers</h2><button className="text-button" onClick={data.reload}>Refresh</button></div>
      <ErrorBox error={data.error} retry={data.reload} />
      {data.loading && <Loading />}
      {data.data && (data.data.transfers.length ? <div className="table-wrap"><table>
        <thead><tr><th>Date</th><th>Amount</th><th>Destination</th><th>Status</th><th className="right">Transaction</th></tr></thead>
        <tbody>{data.data.transfers.map(t => <tr key={t.signature}>
          <td>{date(t.created / 1000)}</td><td>{amount(Number(t.amount))} {t.asset === SOL ? "SOL" : t.asset === USDC ? "USDC" : "tUSD"}</td>
          <td title={t.destination}>{short(t.destination)}</td>
          <td>{(statuses[t.signature] === "confirmed" || statuses[t.signature] === "failed" ? statuses[t.signature] : t.status && t.status !== "pending" ? t.status : statuses[t.signature]) ?
              <span>{t.status && t.status !== "pending" ? t.status : statuses[t.signature]}</span> :
            <button className="text-button" onClick={() => status(t.signature).catch(e => setError(errorMessage(e)))}>Check status</button>}</td>
          <td className="right"><a href={explorer(t.signature, t.cluster)} target="_blank" rel="noreferrer">{short(t.signature)}</a></td>
        </tr>)}</tbody>
      </table></div> : <div className="empty">No reserve transfers on this network.</div>)}
    </section>
    {paidYear && <Modal title={`Tax paid for ${paidYear}`} onClose={() => setPaidYear(null)}>
      <form className="stack" onSubmit={async e => {
        e.preventDefault();
        const n = Number(paidAmount);
        if (paidAmount === "" || !Number.isFinite(n) || n < 0) { setError("Enter a payment amount of zero or more."); return; }
        setBusy(true); setError(null);
        try {
          await api("reserves/paid", { cluster, year: paidYear, amount: n });
          setPaidYear(null); data.reload();
        } catch (err) { setError(errorMessage(err)); }
        finally { setBusy(false); }
      }}>
        <label className="field">Total tax paid for this year (USD)
          <input type="number" required min="0" step="0.01" value={paidAmount} onChange={e => setPaidAmount(e.target.value)} />
        </label>
        <p className="muted small">This records a payment you already made to your tax authority. Tare does not send any money.</p>
        <ErrorBox error={error} />
        <button className="btn full" disabled={busy}>Save payment</button>
      </form>
    </Modal>}

    {review && <Modal title="Review reserve transfer" onClose={() => { if (!busy) setReview(false); }}>
      <dl className="rows">
        <Row label="Amount">{value} {cluster === "devnet" && asset === "USDC" ? "tUSD" : asset}</Row>
        <Row label="Network">{cluster === "devnet" ? "Solana devnet" : "Solana mainnet"}</Row>
        <Row label="Destination"><span className="break">{destination.trim()}</span></Row>
        <Row label="Network fee">{cluster === "devnet" && asset === "USDC" ? "Sponsored by Tare when available" : `0.000005 SOL${asset === "USDC" ? " plus any account creation deposit" : ""}`}</Row>
      </dl>
      <p className="muted small">Check that you control the destination wallet. Blockchain transfers cannot be reversed.</p>
      <button className="btn full" disabled={busy} onClick={() => void transfer()}>{busy ? "Waiting for confirmation…" : "Approve in wallet"}</button>
    </Modal>}
  </>;
}
