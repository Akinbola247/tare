"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { BadgeCheck, ChevronDown, ExternalLink, LockKeyhole } from "lucide-react";
import { estimateSale, positionBasis } from "@/lib/accounting";
import { amount, api, compact, exceedsBalance, money, price, rawToDecimal, short } from "@/lib/format";
import { profileSale, saleDisposals, taxConfigured } from "@/lib/tax";
import { PostSale } from "./post-sale";
import { SOL, USDC, type Candle, type Quote, type Token } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { TokenPicker } from "./markets";
import { DevnetFunds } from "./devnet";
import { useSession, WatchButton } from "./session";
import { Change, ErrorBox, explorer, Loading, Modal, PageHead, Row, safeUrl, sleep, TokenIcon, useResource } from "./ui";

const PriceChart = dynamic(() => import("./price-chart"), { ssr: false, loading: () => <Loading text="Loading chart…" /> });

interface Pool { address: string; dex: string; url: string; liquidity: number; volume: number; pair: string }
interface MarketTrade { signature: string; time: string; wallet: string; side: string; usd: number | null; price: number | null }

function fractionRaw(raw: string, fraction: number): string {
  return (BigInt(raw) * BigInt(Math.round(fraction * 10000)) / 10000n).toString();
}

const feeLabel = (quote: Quote) => quote.tareFeeBps == null ? "Tare and Vibed fee, included" : `Tare fee (${quote.tareFeeBps / 100}%, included)`;

export function Trade({ mint }: { mint: string }) {
  const router = useRouter();
  const { wallet, portfolio, ledger, session, openConnect, signTransaction, refresh, network, setNetwork, setNetworkLocked } = useSession();
  const devnet = network === "devnet";
  const [scenario, setScenario] = useState<0 | 20 | -20>(0);
  const tokenResource = useResource<Token>(`token?mint=${mint}`, 60000);
  const token = tokenResource.data;
  const [range, setRange] = useState("1D");
  const [mode, setMode] = useState<"line" | "candles">("line");
  const chart = useResource<{ candles: Candle[]; pools: Pool[] }>(`candles?mint=${mint}&range=${range}`, 120000);
  const [tab, setTab] = useState<"details" | "trades" | "pools">("details");
  const trades = useResource<MarketTrade[]>(tab === "trades" ? `trades?mint=${mint}` : null, 60000);
  const [picker, setPicker] = useState(false);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [value, setValue] = useState("");
  const [slippage, setSlippage] = useState(100);
  const [provider, setProvider] = useState<"auto" | "jupiter" | "vibed">("auto");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [manualBasis, setManualBasis] = useState("");
  const [manualRate, setManualRate] = useState("");
  const [result, setResult] = useState<{ status: string; signature: string | null; id: string; message?: string } | null>(null);
  const [executedSide, setExecutedSide] = useState<"buy" | "sell" | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const reference = devnet ? token?.referenceMint ?? mint : mint;
  const holding = portfolio.data?.holdings.find(h => devnet
    ? h.mint !== SOL && h.token?.referenceMint === reference
    : h.mint === mint);
  const assetMint = devnet
    ? token?.devnetMint ?? holding?.mint ?? ledger.data?.tokens.find(t => t.mint !== SOL && t.referenceMint === reference)?.mint ?? null
    : mint;
  const usdc = portfolio.data?.holdings.find(h => devnet ? h.token?.referenceMint === USDC : h.mint === USDC);
  const position = assetMint ? ledger.data?.positions[assetMint] : undefined;
  const average = position && position.quantity > 0 && position.unknownQuantity === 0 ? position.cost / position.quantity : null;
  const rate = wallet && ledger.data?.settings.taxRate != null ? ledger.data.settings.taxRate :
    manualRate !== "" && Number(manualRate) >= 0 && Number(manualRate) <= 100 ? Number(manualRate) : null;
  const year = String(new Date().getUTCFullYear());
  const annualGain = ledger.data?.years[year]?.gain ?? 0;

  // Vibed needs a connected wallet, and purchases between $1 and $10,000.
  const vibedFits = Boolean(session?.vibedTrading && wallet && !devnet) && (side === "sell" || (Number(value) >= 1 && Number(value) <= 10000));
  const usesVibed = provider === "vibed" || (provider === "auto" && vibedFits);

  const available = side === "buy" ? usdc : holding;
  const expired = quote ? Math.max(now, 0) >= quote.expiresAt : false;

  const profile = wallet && ledger.data && taxConfigured(ledger.data.settings) &&
    ledger.data.settings.country && ledger.data.settings.country !== "custom" ? ledger.data : null;

  const estimate = useMemo(() => {
    if (!quote || quote.side !== "sell") return null;
    const recorded = positionBasis(position, quote.input);
    const basis = manualBasis !== "" && Number(manualBasis) >= 0 ? Number(manualBasis) : recorded;
    const fee = quote.networkFeeUsd ?? 0;
    const proceeds = quote.output - fee;
    if (profile) {
      const time = now ? now / 1000 : undefined;
      const disposals = saleDisposals(position, quote.input, proceeds, basis, profile.settings, time, fee);
      return { basis, recorded, proceeds, disposals, ...profileSale(profile.years, profile.settings, proceeds, basis, disposals, time) };
    }
    return { basis, recorded, proceeds, disposals: [], ...estimateSale(proceeds, basis, annualGain, rate) };
  }, [quote, position, manualBasis, annualGain, rate, profile, now]);

  function reset() { setQuote(null); setError(null); }

  function setPortion(fraction: number) {
    reset();
    if (!available) return;
    let raw = BigInt(fractionRaw(available.raw, fraction));
    if (side === "sell" && !devnet && mint === SOL) {
      const spendable = BigInt(available.raw) - 5_000_000n;
      const max = spendable > 0n ? spendable : 0n;
      if (raw > max) raw = max;
    }
    setValue(rawToDecimal(raw, available.decimals));
  }

  async function getQuote() {
    setBusy(true); setError(null); setResult(null);
    try {
      const request = (from: "jupiter" | "vibed") =>
        api<Quote>("quote", { mint, side, amount: value, slippageBps: slippage, provider: from, ...(devnet ? { scenario } : {}) });
      const q = !usesVibed ? await request("jupiter") : provider === "vibed" ? await request("vibed") :
        await request("vibed").catch(() => request("jupiter"));
      setQuote(q); setNow(Date.now());
    } catch (e) { setQuote(null); setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function checkStatus(id: string, signature: string | null, attempts = 1) {
    for (let i = 0; i < attempts; i++) {
      const s = await api<{ status: string; signature: string | null }>(`trade/status?id=${id}`);
      if (s.status === "confirmed" || s.status === "failed") {
        setResult({ ...s, id });
        refresh();
        if (devnet) tokenResource.reload();
        if (s.status === "confirmed") { setValue(""); setQuote(null); }
        return;
      }
      if (i < attempts - 1) await sleep(2500);
    }
    setResult({ id, signature, status: "pending", message: "Confirmation is still pending. Check this transaction before placing another trade." });
  }

  async function execute() {
    if (!quote) return;
    setExecutedSide(quote.side);
    setBusy(true); setNetworkLocked(true); setError(null);
    try {
      const built = await api<{ id: string; transaction: string }>("trade/build", { id: quote.id });
      const signed = await signTransaction(built.transaction, network);
      const submitted = await api<{ id: string; signature: string; status: string; error?: string }>("trade/submit", { id: built.id, transaction: signed });
      setReview(false);
      setQuote(null);
      setResult({ id: submitted.id, signature: submitted.signature, status: "pending", message: submitted.error });
      await checkStatus(submitted.id, submitted.signature, 20);
    } catch (e) {
      setError(errorMessage(e));
      setReview(false);
      setQuote(null);
    } finally { setBusy(false); setNetworkLocked(false); }
  }

  if (tokenResource.loading) return <Loading text="Loading asset…" />;
  if (!token) return <><PageHead title="Trade" description="Choose a Solana asset to trade." /><ErrorBox error={tokenResource.error} retry={tokenResource.reload} />
    <Link href="/app/markets" className="btn">Browse markets</Link></>;

  const cashSymbol = devnet ? "tUSD" : "USDC";
  const inputSymbol = side === "buy" ? cashSymbol : token.symbol;
  const outputSymbol = side === "buy" ? token.symbol : cashSymbol;
  const insufficient = Boolean(wallet && portfolio.data && exceedsBalance(
    value, available?.raw ?? "0",
    available?.decimals ?? (side === "buy" ? 6 : token.decimals),
  ));

  return <>
    <PageHead title="Trade" description="See what you'll keep after fees and estimated taxes before you sell.">
      <button className="btn secondary" onClick={() => setPicker(true)}>Choose asset <ChevronDown size={16} /></button>
    </PageHead>
    {devnet && <DevnetFunds />}
    <div className="trade-grid">
      <div className="stack">
        <section className="panel chart-panel">
          <div className="between wrap-flex">
            <div className="token-link"><TokenIcon token={token} mint={mint} /><div>
              <h2>{token.name} {token.verified && !devnet && <BadgeCheck className="verified" size={19} aria-label="Verified by Jupiter" />}</h2>
              <small>{token.symbol} / {cashSymbol} on Solana {network}</small></div></div>
            <div className="actions"><WatchButton mint={reference} symbol={token.symbol} />
              <div className="segmented"><button aria-pressed={mode === "line"} onClick={() => setMode("line")}>Line</button>
                <button aria-pressed={mode === "candles"} onClick={() => setMode("candles")}>Candles</button></div></div>
          </div>
          <div className="asset-price"><strong>{price(token.price)}</strong><Change value={token.change} /><span className="muted small">24h</span></div>
          <div className="chips compact-chips" aria-label="Chart range">
            {["1H", "1D", "1W", "1M", "3M", "1Y"].map(r => <button key={r} className={range === r ? "chip active" : "chip"} aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>)}
          </div>
          {chart.loading ? <div className="chart"><Loading text="Loading price history…" /></div> :
            chart.error && !chart.data ? <div className="chart chart-empty"><ErrorBox error={chart.error} retry={chart.reload} /></div> :
            chart.data?.candles.length ? <PriceChart data={chart.data.candles} mode={mode} average={average} /> :
            <div className="chart chart-empty"><p className="muted">Price history is not available for this asset yet.</p></div>}
          <div className="asset-stats">
            <div><span>Your holdings</span><strong>{wallet && portfolio.data ? `${amount(holding?.amount ?? 0)} ${token.symbol}` : "—"}</strong></div>
            <div><span>Market cap</span><strong>{compact(token.marketCap)}</strong></div>
            <div><span>Liquidity</span><strong>{compact(token.liquidity)}</strong></div>
            <div><span>24h volume</span><strong>{compact(token.volume)}</strong></div>
          </div>
        </section>

        {side === "sell" && holding && holding.amount > 0 && <section className="panel">
          <h2>Compare sale amounts</h2><p className="muted">Estimated values at the current market price. Select an amount, then get a live quote.</p>
          <div className="compare-grid">{[0.25, 0.5, 0.75, 1].map(f => {
            const qty = holding.amount * f;
            const gross = token.price != null ? qty * token.price : null;
            const basis = positionBasis(position, qty);
            const e = gross == null ? null : profile
              ? profileSale(profile.years, profile.settings, gross, basis, saleDisposals(position, qty, gross, basis, profile.settings))
              : estimateSale(gross, basis, annualGain, rate);
            return <button className="compare" key={f} onClick={() => setPortion(f)}>
              <span>{f === 1 ? "Sell all" : `Sell ${f * 100}%`}</span>
              <strong>{money(e?.keep ?? gross)}</strong>
              <small>{e?.keep != null ? "After estimated tax" : "Market value"}</small>
            </button>;
          })}</div>
        </section>}

        <section className="panel">
          <div className="line-tabs" role="tablist" aria-label="Asset information">
            {([["details", "Asset details"], ["trades", "Recent trades"], ["pools", "Liquidity pools"]] as const).map(([id, label]) =>
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
          </div>
          {tab === "details" && <div role="tabpanel">
            <dl className="rows">
              {devnet ? <>
                <Row label="Devnet token address">{token.devnetMint ? <a href={`https://solscan.io/token/${token.devnetMint}?cluster=devnet`} target="_blank" rel="noreferrer">{short(token.devnetMint)} <ExternalLink size={13} /></a> : "Created with the first devnet purchase"}</Row>
                <Row label="Price reference"><a href={`https://solscan.io/token/${reference}`} target="_blank" rel="noreferrer">{short(reference)} <ExternalLink size={13} /></a></Row>
              </> : <Row label="Token address"><a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noreferrer">{short(mint)} <ExternalLink size={13} /></a></Row>}
              {devnet ? <>
                <Row label="Devnet mint authority">Tare</Row>
                <Row label="Execution">Atomic exchange of devnet test tokens</Row>
              </> : <>
                <Row label="Jupiter verification">{token.verified ? "Verified" : "Not verified"}</Row>
                <Row label="Holders">{token.holders?.toLocaleString("en-US") ?? "—"}</Row>
                <Row label="Mint authority">{token.mintAuthorityDisabled == null ? "Unknown" : token.mintAuthorityDisabled ? "Disabled" : "Enabled"}</Row>
                <Row label="Freeze authority">{token.freezeAuthorityDisabled == null ? "Unknown" : token.freezeAuthorityDisabled ? "Disabled" : "Enabled"}</Row>
                <Row label="Top holders">{token.topHoldersPercentage == null ? "—" : `${token.topHoldersPercentage.toFixed(2)}%`}</Row>
              </>}
              {wallet && <Row label="Average recorded cost">{average != null ? price(average) : "—"}</Row>}
            </dl>
            {!devnet && !token.verified && <div className="notice">This token is not verified by Jupiter. Check its address before trading.</div>}
          </div>}
          {tab === "trades" && <div role="tabpanel">
            {trades.loading && <Loading text="Loading recent trades…" />}<ErrorBox error={trades.error} retry={trades.reload} />
            {trades.data && (trades.data.length ? <div className="table-wrap"><table>
              <thead><tr><th>Time</th><th>Type</th><th className="right">Price</th><th className="right">Value</th><th className="right">Transaction</th></tr></thead>
              <tbody>{trades.data.map((t, i) => <tr key={t.signature + i}>
                <td>{new Date(t.time).toLocaleTimeString("en-GB")}</td><td className={t.side === "buy" ? "gain" : "loss"}>{t.side}</td>
                <td className="right">{price(t.price)}</td><td className="right">{money(t.usd)}</td>
                <td className="right"><a href={explorer(t.signature, network)} target="_blank" rel="noreferrer">{short(t.signature)}</a></td>
              </tr>)}</tbody>
            </table></div> : <div className="empty">No recent trades are available.</div>)}
          </div>}
          {tab === "pools" && <div role="tabpanel">
            {chart.loading && <Loading />}
            {chart.data?.pools.length ? <div className="table-wrap"><table>
              <thead><tr><th>Exchange</th><th>Pair</th><th className="right">Liquidity</th><th className="right">24h volume</th></tr></thead>
              <tbody>{chart.data.pools.map(p => <tr key={p.address}><td><a href={safeUrl(p.url)} target="_blank" rel="noreferrer">{p.dex}</a></td>
                <td>{p.pair}</td><td className="right">{compact(p.liquidity)}</td><td className="right">{compact(p.volume)}</td></tr>)}</tbody>
            </table></div> : !chart.loading && <div className="empty">No liquidity pool information is available.</div>}
          </div>}
        </section>
      </div>

      <aside className="panel order-panel">
        <div className="between"><h2>{side === "buy" ? "Buy" : "Sell"} {token.symbol}</h2></div>
        {reference === USDC ? <div className="empty"><p>{cashSymbol} is the currency used to buy and sell assets on Tare. Choose another asset to trade.</p>
          <button className="btn" onClick={() => setPicker(true)}>Choose asset</button></div> : <>
          <div className="segmented full">
            {(["buy", "sell"] as const).map(s => <button key={s} aria-pressed={side === s} disabled={busy}
              onClick={() => { setSide(s); setValue(""); setManualBasis(""); reset(); }}>{s === "buy" ? "Buy" : "Sell"}</button>)}
          </div>
          <form onSubmit={e => { e.preventDefault(); void getQuote(); }}>
            <div className="between"><label htmlFor="trade-amount">{side === "buy" ? "Amount to spend" : "Amount to sell"}</label>
              <span className="muted small">{wallet ? `${amount(available?.amount ?? 0)} ${inputSymbol} available` : ""}</span></div>
            <div className="amount-input"><input id="trade-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={value}
              disabled={busy} onChange={e => { setValue(e.target.value); reset(); }} /><span>{inputSymbol}</span></div>
            {side === "buy" ? <div className="portions">{[10, 25, 50, 100].map(n => <button type="button" key={n} disabled={busy}
              onClick={() => { setValue(String(n)); reset(); }}>${n}</button>)}</div> :
              <div className="portions">{[0.25, 0.5, 0.75, 1].map(f => <button type="button" key={f} disabled={busy || !holding?.amount}
                onClick={() => setPortion(f)}>{f === 1 ? "Max" : `${f * 100}%`}</button>)}</div>}
            {devnet && <label className="field">Devnet price scenario
                  <select value={scenario} disabled={busy} onChange={e => { setScenario(Number(e.target.value) as 0 | 20 | -20); reset(); }}>
                    <option value={0}>Current market price</option>
                    <option value={20}>20% above current price</option>
                    <option value={-20}>20% below current price</option>
                  </select>
                </label>}
            <details className="order-settings"><summary>Order settings</summary>
              <div className="stack">
                {!devnet && <><label className="field">Trading provider<select value={provider} disabled={busy} onChange={e => { setProvider(e.target.value as "auto" | "jupiter" | "vibed"); reset(); }}>
                  <option value="auto">{session?.vibedTrading ? "Automatic: Vibed, then Jupiter" : "Automatic"}</option>
                  {session?.vibedTrading && <option value="vibed">Vibed</option>}
                  <option value="jupiter">Jupiter</option>
                </select></label>
                </>}
                {(devnet || !usesVibed) && <label className="field">Maximum slippage<select value={slippage} disabled={busy} onChange={e => { setSlippage(Number(e.target.value)); reset(); }}>
                  {[10, 50, 100, 200, 300, 500].map(n => <option key={n} value={n}>{n / 100}%</option>)}
                </select></label>}
              </div>
            </details>
            {side === "sell" && <div className="estimate-fields">
              {(!wallet || ledger.data?.settings.taxRate == null) && <label className="field">Estimated tax rate (%)
                <input type="number" min="0" max="100" step="0.01" placeholder="Enter your rate" value={manualRate} onChange={e => setManualRate(e.target.value)} /></label>}
              <label className="field">Original cost override (USD, optional)
                <input type="number" min="0" step="any" placeholder={quote && positionBasis(position, quote.input) != null ? "Using your recorded cost" : "Cost of the tokens being sold"}
                  value={manualBasis} onChange={e => setManualBasis(e.target.value)} /></label>
            </div>}
            {insufficient && <div className="notice">Your available {inputSymbol} balance is lower than this amount.</div>}
            <button className={quote ? "btn secondary full" : "btn full"} disabled={busy || !value || Number(value) <= 0}>
              {busy ? "Please wait…" : quote ? "Refresh quote" : "Get live quote"}
            </button>
          </form>
          <ErrorBox error={error} />
          {quote && <div className="quote" data-testid="quote">
            <div className="net-box">
              <span>{side === "buy" ? "You receive" : estimate?.keep != null ? "Left after setting aside tax" : "Estimated sale proceeds"}</span>
              <strong>{side === "buy" ? `${amount(quote.output)} ${token.symbol}` : money(estimate?.keep ?? estimate?.proceeds)}</strong>
              {side === "sell" && <small>{estimate?.keep != null ? "Tax remains in your wallet until you move it." :
                estimate?.basis == null ? "Enter or import the original cost to estimate tax." : "Enter a tax rate to estimate tax."}</small>}
            </div>
            <dl className="rows">
              <Row label="You pay">{amount(quote.input)} {inputSymbol}</Row>
              <Row label="You receive">{amount(quote.output)} {outputSymbol}</Row>
              <Row label="Minimum received">{amount(quote.minimumOutput)} {outputSymbol}</Row>
              <Row label="Estimated network fee">{devnet ? `Sponsored by Tare when available` : money(quote.networkFeeUsd)}</Row>
              {quote.tareFeeUsd != null && <Row label={feeLabel(quote)}>{money(quote.tareFeeUsd)}</Row>}
              {quote.accountSetupUsd != null && <Row label="Includes one-time account setup">{money(quote.accountSetupUsd)}</Row>}
              {quote.priceImpact != null && <Row label="Price impact">{quote.priceImpact.toFixed(2)}%</Row>}
              <Row label="Route">{quote.route.join(", ") || (quote.provider === "vibed" ? "Vibed" : "Jupiter")}</Row>
              {estimate && <>
                <Row label="Original cost">{money(estimate.basis)}</Row>
                <Row label="Realized gain / loss">{money(estimate.gain)}</Row>
                {profile && ["US", "DE", "AU"].includes(profile.settings.country ?? "") && estimate.disposals.length > 0 && <>
                  <Row label="Short-term gain / loss">{money(estimate.disposals.filter(d => d.term === "short").reduce((s, d) => s + (d.gain ?? 0), 0))}</Row>
                  <Row label="Long-term gain / loss">{money(estimate.disposals.filter(d => d.term === "long").reduce((s, d) => s + (d.gain ?? 0), 0))}</Row>
                  {estimate.disposals.some(d => d.term === "unknown") &&
                    <Row label="Unknown holding period">{money(estimate.disposals.filter(d => d.term === "unknown").reduce((s, d) => s + (d.gain ?? 0), 0))}</Row>}
                </>}
                <Row label={estimate.tax != null && estimate.tax < 0 ? "Reduction in estimated annual tax" : "Suggested tax reserve"}>
                  {money(estimate.tax == null ? null : Math.abs(estimate.tax))}</Row>
              </>}
            </dl>
            <p className="muted small">{expired ? "This quote has expired. Refresh it to continue." : `Quote expires in ${Math.max(0, Math.ceil((quote.expiresAt - now) / 1000))} seconds.`}</p>
            {!wallet ? <button className="btn full" onClick={openConnect}>Connect wallet to trade</button> :
              <button className="btn full" disabled={busy || expired || insufficient || (!devnet && !session?.tradingEnabled) || result?.status === "pending"}
                onClick={() => setReview(true)}>Review {side === "buy" ? "purchase" : "sale"}</button>}
          </div>}
          {session && !devnet && !session.tradingEnabled && <div className="notice"><div>Live quotes are available. Mainnet trading will open when Tare goes live.
            {" "}<button type="button" className="text-button" onClick={() => setNetwork("devnet")}>Switch to devnet</button></div></div>}
          {result && <div className={`notice ${result.status === "failed" ? "error" : result.status === "confirmed" ? "success" : ""}`} role="status">
            <div><strong>{result.status === "confirmed" ? "Trade confirmed" : result.status === "failed" ? "Trade failed or expired" : "Trade submitted"}</strong>
              {result.message && <p>{result.message}</p>}
              {result.signature && <a href={explorer(result.signature, network)} target="_blank" rel="noreferrer">View transaction</a>}
              {result.status === "confirmed" && <div className="actions"><Link className="text-link" href="/app/records">View tax records</Link><Link className="text-link" href="/app/reserves">Open tax reserve</Link></div>}
              {result.status === "pending" && <div className="actions"><button className="text-button" disabled={busy} onClick={() => checkStatus(result.id, result.signature).catch(e => setError(errorMessage(e)))}>Check status</button>
                {!busy && <button className="text-button" onClick={() => setResult(null)}>Dismiss</button>}</div>}
            </div>
          </div>}
          <p className="approval"><LockKeyhole size={14} />You approve every trade in your wallet.</p>
        </>}
      </aside>
    </div>
    {result?.status === "confirmed" && executedSide === "sell" && <PostSale key={result.id} signature={result.signature} />}
    {picker && <Modal title="Choose an asset" onClose={() => setPicker(false)}>
      <TokenPicker onSelect={m => router.push(`/app/trade/${m}`)} onClose={() => setPicker(false)} />
    </Modal>}
    {review && quote && <Modal title={`Review ${side === "buy" ? "purchase" : "sale"}`} onClose={() => { if (!busy) setReview(false); }}>
      <dl className="rows">
        <Row label="You pay">{amount(quote.input)} {inputSymbol}</Row>
        <Row label="You receive">{amount(quote.output)} {outputSymbol}</Row>
        <Row label="Minimum received">{amount(quote.minimumOutput)} {outputSymbol}</Row>
        <Row label="Network">{devnet ? "Solana devnet — test funds" : "Solana mainnet"}</Row>
        <Row label="Estimated network fee">{devnet ? "Sponsored by Tare when available" : money(quote.networkFeeUsd)}</Row>
        {quote.tareFeeUsd != null && <Row label={feeLabel(quote)}>{money(quote.tareFeeUsd)}</Row>}
        {quote.accountSetupUsd != null && <Row label="Includes one-time account setup">{money(quote.accountSetupUsd)}</Row>}
        {estimate && <Row label="Suggested tax reserve">{money(estimate.tax)}</Row>}
        <Row label="Wallet">{short(wallet || "")}</Row>
      </dl>
      <p className="muted small">The full proceeds arrive in your wallet. Any tax reserve is an estimate for you to manage.</p>
      <button className="btn full" disabled={busy || expired} onClick={() => void execute()}>{busy ? "Waiting for wallet and confirmation…" : expired ? "Quote expired" : "Approve in wallet"}</button>
    </Modal>}
  </>;
}
