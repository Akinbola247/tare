"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Search } from "lucide-react";
import { amount, date, isAddress, money, short } from "@/lib/format";
import { STABLES, USDC, type Holding } from "@/lib/types";
import { positionBasis } from "@/lib/accounting";
import { useSession, type WalletData } from "./session";
import { DevnetFunds } from "./devnet";
import { SyncHistory } from "./sync";
import { Change, ErrorBox, explorer, Loading, PageHead, TokenLink, useResource } from "./ui";

export function ScanForm({ initial = "" }: { initial?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return <form className="scan-form" noValidate onSubmit={e => {
    e.preventDefault();
    const address = value.trim();
    if (!isAddress(address)) { setError("Enter a valid Solana wallet address."); return; }
    setError(null);
    router.push(`/app/wallet?address=${encodeURIComponent(address)}`);
  }}>
    <label className="field grow">Solana wallet address
      <input value={value} onChange={e => setValue(e.target.value)} placeholder="Enter a Solana wallet address" autoComplete="off" spellCheck={false}
        aria-invalid={Boolean(error)} />
    </label>
    <button className="btn"><Search size={17} />Scan wallet</button>
    {error && <div className="form-error"><ErrorBox error={error} /></div>}
  </form>;
}

function PublicActivity({ address }: { address: string }) {
  const { network } = useSession();
  const activity = useResource<{ signature: string; time: number | null; failed: boolean }[]>(`wallet/activity?address=${address}&network=${network}`);
  return <section className="panel">
    <h2>Recent wallet activity</h2>
    <ErrorBox error={activity.error} retry={activity.reload} />
    {activity.loading && <Loading text="Loading recent transactions…" />}
    {activity.data && (activity.data.length ? <div className="table-wrap"><table>
      <thead><tr><th>Date</th><th>Status</th><th className="right">Transaction</th></tr></thead>
      <tbody>{activity.data.map(t => <tr key={t.signature}>
        <td>{t.time ? date(t.time) : "—"}</td>
        <td className={t.failed ? "loss" : "gain"}>{t.failed ? "Failed" : "Confirmed"}</td>
        <td className="right"><a href={explorer(t.signature, network)} target="_blank" rel="noreferrer">{short(t.signature)}</a></td>
      </tr>)}</tbody>
    </table></div> : <div className="empty">No transactions found for this wallet.</div>)}
  </section>;
}

export function WalletView({ initialAddress }: { initialAddress?: string }) {
  const { wallet, portfolio, ledger, openConnect, network } = useSession();
  const devnet = network === "devnet";
  const address = initialAddress || wallet;
  const own = Boolean(address && address === wallet);
  const publicData = useResource<WalletData>(address && !own && isAddress(address) ? `wallet?address=${address}&network=${network}` : null);
  const data = own ? portfolio : publicData;
  const [filter, setFilter] = useState("");
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const holdings = data.data?.holdings ?? [];
  const total = holdings.reduce((s, h) => s + (h.value ?? 0), 0);
  const isStable = (h: Holding) => devnet ? h.token?.referenceMint === USDC : STABLES.has(h.mint);
  const stable = holdings.filter(isStable).reduce((s, h) => s + (h.value ?? 0), 0);
  const unpriced = holdings.filter(h => h.value == null && h.amount > 0).length;
  const visible = holdings.filter(h => (!verifiedOnly || h.token?.verified) &&
    (!filter || `${h.mint} ${h.token?.symbol ?? ""} ${h.token?.name ?? ""}`.toLowerCase().includes(filter.toLowerCase())));

  return <>
    <PageHead title={own ? "Your wallet" : "Wallet scan"} description="View SOL, SPL tokens, and Token-2022 assets directly from Solana.">
      {wallet && !own && <Link className="btn secondary" href="/app/wallet">View my wallet</Link>}
    </PageHead>
    {devnet && (!address || own) && <DevnetFunds />}
    <section className="panel"><ScanForm key={initialAddress || ""} initial={initialAddress || ""} /></section>
    {address && !isAddress(address) && <ErrorBox error="Enter a valid Solana wallet address." />}
    {!address && <div className="panel empty large"><h2>Check any Solana wallet</h2>
      <p>Enter a public address above. You can also connect your wallet to import your private tax records.</p>
      <button className="btn" onClick={openConnect}>Connect wallet</button></div>}
    {data.loading && <div className="panel"><Loading text="Reading wallet balances from Solana…" /></div>}
    <ErrorBox error={data.error} retry={data.reload} />
    {data.data && <>
      <div className="between wrap-flex"><span className="muted break">Address: <a href={`https://solscan.io/account/${address}${devnet ? "?cluster=devnet" : ""}`} target="_blank" rel="noreferrer">{address}</a></span>
        <button className="text-button" onClick={data.reload}>Refresh balances</button></div>
      <div className="stats-grid three">
        <div className="stat dark-stat"><span>Priced wallet value</span><strong>{money(total)}</strong></div>
        <div className="stat"><span>{devnet ? "Test dollars (tUSD)" : "USDC and USDT"}</span><strong>{money(stable)}</strong></div>
        <div className="stat"><span>Assets held</span><strong>{holdings.filter(h => h.amount > 0).length}</strong></div>
      </div>
      {data.data.warnings.map(w => <div className="notice" key={w}>{w}</div>)}
      <section className="panel">
        <div className="toolbar"><h2>Holdings</h2><div className="actions">
          <label className="check"><input type="checkbox" checked={verifiedOnly} onChange={e => setVerifiedOnly(e.target.checked)} />Verified only</label>
          <input aria-label="Filter holdings" placeholder="Filter holdings" value={filter} onChange={e => setFilter(e.target.value)} />
        </div></div>
        {visible.length ? <div className="table-wrap"><table>
          <thead><tr><th>Asset</th><th className="right">Balance</th><th className="right">Value</th><th className="right hide-mobile">24h</th>
            {own && <th className="right hide-mobile">Unrealized gain / loss</th>}<th className="right">Action</th></tr></thead>
          <tbody>{visible.map(h => {
            const basis = own && h.amount > 0 ? positionBasis(ledger.data?.positions[h.mint], h.amount) : null;
            const unrealized = basis != null && h.value != null && !isStable(h) ? h.value - basis : null;
            return <tr key={h.mint}>
              <td><TokenLink token={h.token} mint={h.mint} /></td>
              <td className="right">{amount(h.amount)}</td><td className="right strong">{money(h.value)}</td>
              <td className="right hide-mobile"><Change value={h.token?.change} /></td>
              {own && <td className={`right hide-mobile ${unrealized != null ? unrealized >= 0 ? "gain" : "loss" : ""}`}>{money(unrealized)}</td>}
              <td className="right">{h.token ? <Link className="text-link" href={`/app/trade/${h.token.referenceMint || h.mint}`}>Trade</Link> : "—"}</td>
            </tr>;
          })}</tbody>
        </table></div> : <div className="empty">No holdings match this filter.</div>}
        {unpriced > 0 && <p className="muted small section-note">{unpriced} unpriced {unpriced === 1 ? "asset is" : "assets are"} excluded from the wallet value.</p>}
      </section>
      <PublicActivity address={data.data.wallet} />
      {own ? <><div className="panel"><SyncHistory /></div><div><Link className="btn secondary" href="/app/records">Open tax records</Link></div></> :
        <div className="panel between wrap-flex"><div><h2>Is this your wallet?</h2><p className="muted">Connect {short(address || "")} to import its history and calculate your cost basis.</p></div>
          {!wallet && <button className="btn" onClick={openConnect}>Connect wallet</button>}</div>}
      <p className="footnote">{devnet ? "Balances are read from Solana devnet. Tare test tokens are valued using current market prices." : "Wallet values use current market prices."}</p>
    </>}
  </>;
}
