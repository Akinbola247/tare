"use client";

import Link from "next/link";
import { useState } from "react";
import { amount, api, money, price } from "@/lib/format";
import { SOL, type Quote, type Token } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { ScanForm } from "./wallet";
import { TaxReview } from "./tax-review";
import { Change, ErrorBox, Loading, Logo, Row, TokenLink, useResource } from "./ui";

function Calculator() {
  const sol = useResource<Token>(`token?mint=${SOL}`, 60000);
  const [quantity, setQuantity] = useState("1");
  const [cost, setCost] = useState("");
  const [rate, setRate] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const proceeds = quote ? quote.output - (quote.networkFeeUsd ?? 0) : null;
  const gain = proceeds != null && cost !== "" && Number(cost) >= 0 ? proceeds - Number(cost) : null;
  const tax = gain != null && rate !== "" && Number(rate) >= 0 && Number(rate) <= 100 ? Math.max(0, gain) * Number(rate) / 100 : null;

  return <div className="scale" aria-label="Live SOL sale calculator">
    <div className="platform" /><div className="scale-neck" />
    <div className="scale-body">
      <div className="scale-top"><strong>tare</strong><span>Live SOL price {sol.data ? price(sol.data.price) : ""}</span></div>
      <div className="display">
        <div className="display-label">{tax != null ? "Left after setting aside tax" : "Estimated sale proceeds"}</div>
        <div className="scale-net" data-testid="landing-net">{proceeds != null ? money(proceeds - (tax ?? 0)) : "—"}</div>
        <div className="display-note">{gain != null && tax != null ? `${money(gain - tax)} ${gain - tax < 0 ? "result" : "profit"} after estimated tax` :
          quote ? "Add your original cost and tax rate to see the full picture." : "Get a live quote to calculate your sale."}</div>
      </div>
      <form onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError(null);
        try { setQuote(await api<Quote>("quote", { mint: SOL, side: "sell", amount: quantity, slippageBps: 100, provider: "jupiter" })); }
        catch (err) { setError(errorMessage(err)); setQuote(null); }
        finally { setBusy(false); }
      }}>
        <div className="scale-fields">
          <label>SOL to sell<input aria-label="SOL to sell" inputMode="decimal" required value={quantity} disabled={busy}
            onChange={e => { setQuantity(e.target.value); setQuote(null); }} /></label>
          <label>Original cost ($)<input aria-label="Original cost ($)" type="number" min="0" step="any" placeholder="Your cost" value={cost} onChange={e => setCost(e.target.value)} /></label>
          <label>Tax rate (%)<input aria-label="Tax rate (%)" type="number" min="0" max="100" step="any" placeholder="Your rate" value={rate} onChange={e => setRate(e.target.value)} /></label>
        </div>
        <button className="btn light full" disabled={busy || !quantity}>{busy ? "Getting quote…" : "Calculate with live quote"}</button>
      </form>
      <ErrorBox error={error || sol.error} />
    </div>
    <div className="receipt"><dl className="rows">
      <Row label="SOL market value">{quote ? money(quote.inputUsd) : "—"}</Row>
      <Row label="USDC received from swap">{quote ? `${amount(quote.output)} USDC` : "—"}</Row>
      <Row label="Estimated network fee">{quote ? money(quote.networkFeeUsd) : "—"}</Row>
      {quote?.tareFeeUsd != null && <Row label={`Tare fee (${(quote.tareFeeBps ?? 0) / 100}%, already deducted)`}>{money(quote.tareFeeUsd)}</Row>}
      <Row label="Suggested tax reserve" total>{money(tax)}</Row>
    </dl></div>
  </div>;
}

function LiveMarkets() {
  const [category, setCategory] = useState("major");
  const data = useResource<{ tokens: Token[] }>(`markets?category=${category}`, 60000);
  return <div>
    <div className="line-tabs" role="tablist" aria-label="Explore Solana markets">
      {[["major", "Major"], ["stocks", "Tokenized stocks"], ["lst", "Liquid staking"], ["trending", "Trending"]].map(([id, label]) =>
        <button role="tab" key={id} aria-selected={category === id} onClick={() => setCategory(id)}>{label}</button>)}
    </div>
    <div className="landing-market">
      <ErrorBox error={data.error} retry={data.reload} />
      {data.loading && <Loading text="Loading live markets…" />}
      {data.data && <div className="table-wrap"><table>
        <thead><tr><th>Asset</th><th className="right">Price</th><th className="right">24h</th><th className="right"><span className="sr-only">Trade</span></th></tr></thead>
        <tbody>{[...data.data.tokens].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, 6).map(t =>
          <tr key={t.mint}><td><TokenLink token={t} mint={t.mint} /></td><td className="right strong">{price(t.price)}</td>
            <td className="right"><Change value={t.change} /></td><td className="right"><Link className="text-link" href={`/app/trade/${t.mint}`}>View</Link></td></tr>)}</tbody>
      </table></div>}
    </div>
  </div>;
}

export function Landing() {
  const pricing = useResource<{ card_issue_usd: number; online_card: { card_issue_usd: number } }>("cards/pricing");
  return <div className="landing">
    <a className="skip" href="#main">Skip to content</a>
    <div className="hero">
      <header className="wrap landing-header"><Logo dark />
        <nav aria-label="Main navigation"><a href="#product">Product</a><a href="#tax-review">Free tax review</a><a href="#how-it-works">How it works</a><a href="#faq">Questions</a></nav>
        <Link className="btn" href="/app/markets">Open Tare</Link>
      </header>
      <div className="wrap hero-grid">
        <div className="hero-copy"><h1>Know what<br />stays yours.</h1>
          <p>Trade on Solana with a clear view of your fees, estimated taxes, and remaining profit. Tare works it all out before you sell.</p>
          <div className="actions"><Link className="btn" href="/app/markets">Explore markets</Link><a className="btn outline" href="#scan">Scan a wallet</a></div>
          <small>Browse live markets without connecting a wallet. <a className="text-link" href="#tax-review">Get a free 2026 tax review</a></small>
        </div>
        <Calculator />
      </div>
    </div>
    <main id="main">
      <section className="definition"><div className="wrap"><dl><dt>tare <span>noun</span></dt>
        <dd>The weight of a container, subtracted to find the net weight of its contents. Tare applies the same idea to trading: account for fees and estimated taxes to see what&apos;s left.</dd></dl></div></section>
      <TaxReview />

      <section className="landing-section" id="product"><div className="wrap">
        <div className="intro"><h2>Every trade,<br />with the full picture.</h2><p>Explore cryptocurrencies, stablecoins, liquid staking tokens, tokenized stocks, and real-world assets on Solana.</p></div>
        <LiveMarkets />
        <div className="landing-more"><Link className="text-link" href="/app/markets">See all markets</Link></div>
      </div></section>
      <section className="landing-section landing-dark" id="card"><div className="wrap card-section">
        <div><h2>Spend some.<br />Save room for tax.</h2>
          <p>Fund a prepaid virtual card with USDC from your Solana wallet. Tare shows your suggested tax reserve and warns you when a top-up would use that money.</p>
          <Link className="btn light" href="/app/cards">Explore virtual cards</Link></div>
        <div className="landing-card">
          <div className="bankcard"><div className="between"><strong className="wordmark">tare</strong><span>Virtual card</span></div>
            <div className="card-balance">Ready for<br />everyday spending.</div>
            <div className="between"><span>Funded with Solana USDC</span><span>Powered by Vibed</span></div></div>
          {pricing.data && <dl className="rows"><Row label="Online virtual card">{money(pricing.data.online_card.card_issue_usd)}</Row>
            <Row label="Standard virtual card">{money(pricing.data.card_issue_usd)}</Row></dl>}
        </div>
      </div></section>
      <section className="landing-section" id="how-it-works"><div className="wrap">
        <h2>From your wallet to your next trade.</h2>
        <ol className="steps">
          <li><h3>Connect your wallet</h3><p>Import your transaction history with a signature that proves you own the wallet.</p></li>
          <li><h3>Set your tax estimate</h3><p>Choose your tax rate and cost basis method. Review transfers and export your records whenever you need them.</p></li>
          <li><h3>Review and trade</h3><p>Get a live quote, check the costs, and approve each transaction in your own wallet.</p></li>
        </ol>
      </div></section>
      <section className="landing-section landing-faq" id="faq"><div className="wrap faq-grid">
        <h2>Questions<br />about Tare.</h2>
        <div>
          <details><summary>Is estimated tax removed after a trade?</summary><p>No. The full proceeds arrive in your wallet. Tare calculates a suggested reserve, and you can choose to move money to a separate wallet.</p></details>
          <details><summary>Does Tare hold my money?</summary><p>No. You approve every transaction in your own wallet, and Tare never asks for your private key.</p></details>
          <details><summary>What does Tare cost?</summary><p>Wallet reviews and tax records are free. Any fee Tare charges on a mainnet swap appears in your quote before you approve it, and you only pay it if the swap succeeds. Solana network fees and virtual card fees are separate.</p></details>
          <details><summary>How accurate are the tax estimates?</summary><p>Tare uses the rate you choose and accounts for recorded gains, losses, and income. Your actual tax depends on your circumstances. You can export your records for a tax professional.</p></details>
          <details><summary>Can I check a wallet without connecting?</summary><p>Yes. Enter any public Solana address to view its current holdings. Connect and sign in to save and manage your transaction history.</p></details>
          <details><summary>Which markets can I trade?</summary><p>Tare lists major Solana assets across several categories and lets you search for other Solana tokens by name or address. Quotes depend on available liquidity.</p></details>
        </div>
      </div></section>
      <section className="landing-section landing-final" id="scan"><div className="wrap final-grid">
        <div><h2>See what&apos;s in<br />your wallet.</h2><p>Start by scanning a Solana wallet. You won&apos;t need to connect it or sign anything.</p></div>
        <ScanForm />
      </div></section>
    </main>
    <footer className="landing-footer"><div className="wrap"><Logo /><span>Know what stays yours.</span>
      <div className="actions"><Link href="/app/markets">Markets</Link><Link href="/app/records">Tax records</Link><Link href="/app/cards">Virtual card</Link><Link href="/privacy">Privacy</Link></div>
    </div></footer>
  </div>;
}
