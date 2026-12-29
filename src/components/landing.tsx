"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { exampleBalance, exampleTax } from "@/lib/example";
import { money, price } from "@/lib/format";
import { safeToSpend } from "@/lib/spend";
import type { Token } from "@/lib/types";
import { CardDemo } from "./card-demo";
import { TaxReview } from "./tax-review";
import { Change, ErrorBox, Loading, Logo, Row, TokenLink, useResource } from "./ui";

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

function SpendScale({ tryExample }: { tryExample: () => void }) {
  return <div className="scale" aria-label="Example of money that is safe to spend">
    <div className="platform" /><div className="scale-neck" />
    <div className="scale-body">
      <div className="scale-top"><strong>tare</strong><span>Example</span></div>
      <div className="display">
        <div className="display-label">Safe to spend</div>
        <div className="scale-net">{money(safeToSpend(exampleBalance, exampleTax))}</div>
        <div className="display-note">Load any of it on your virtual card. The rest covers your tax.</div>
      </div>
    </div>
    <div className="receipt"><dl className="rows">
      <Row label="USDC in your wallet">{money(exampleBalance)}</Row>
      <Row label="Estimated tax on your trades">−{money(exampleTax)}</Row>
      <Row label="Yours to spend" total>{money(safeToSpend(exampleBalance, exampleTax))}</Row>
    </dl><button type="button" className="text-button" onClick={tryExample}>See how this was worked out</button></div>
  </div>;
}

export function Landing() {
  const [example, setExample] = useState(0);
  const tryExample = () => setExample(n => n + 1);
  // Links such as /?example open the finished example review.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("example")) return;
    const timer = setTimeout(() => setExample(1), 0);
    return () => clearTimeout(timer);
  }, []);
  const pricing = useResource<{ card_issue_usd: number; online_card: { card_issue_usd: number } }>("cards/pricing");
  return <div className="landing">
    <a className="skip" href="#main">Skip to content</a>
    <div className="hero">
      <header className="wrap landing-header"><Logo dark />
        <nav aria-label="Main navigation"><a href="#card">Card</a><a href="#tax-review">Tax review</a><a href="#how-it-works">How it works</a><a href="#faq">Questions</a></nav>
        <Link className="btn" href="/app/cards">Open Tare</Link>
      </header>
      <div className="wrap hero-grid">
        <div className="hero-copy"><h1>Know what&apos;s yours to spend.</h1>
          <p>Tare works out the tax you owe on your Solana trades, then lets you spend what&apos;s left with a virtual card.</p>
          <div className="actions"><Link className="btn" href="/app/cards">Get a virtual card</Link><button type="button" className="btn outline" onClick={tryExample}>Try an example</button></div>
          <small>Traded this year? <a className="text-link" href="#tax-review">Check your own wallet for free</a>. No connection needed.</small>
        </div>
        <SpendScale tryExample={tryExample} />
      </div>
    </div>
    <main id="main">
      <section className="definition"><div className="wrap"><dl><dt>tare <span>noun</span></dt>
        <dd>The weight of a container, subtracted to find the net weight of its contents. Tare applies the same idea to trading: take away fees and estimated tax to see what&apos;s really yours.</dd></dl></div></section>
      <TaxReview key={example} startWithExample={example > 0} />

      <section className="landing-section landing-dark" id="card"><div className="wrap card-section">
        <div><h2>A virtual card that<br />leaves your tax alone.</h2>
          <p>Load it with USDC from your Solana wallet. Tare suggests the most you can load, including fees, and warns you before you spend money you need for tax.</p>
          {pricing.data && <p>An online virtual card costs {money(pricing.data.online_card.card_issue_usd)}. One for Apple Pay and Google Pay costs {money(pricing.data.card_issue_usd)}.</p>}
          <Link className="btn dark-outline" href="/app/cards">Get a real virtual card</Link></div>
        <CardDemo />
      </div></section>
      <section className="landing-section" id="product"><div className="wrap">
        <div className="intro"><h2>Every trade,<br />with the full picture.</h2><p>Trade cryptocurrencies, tokenized stocks, and more on Solana. Before you sell, Tare shows what you&apos;d keep after fees and estimated tax.</p></div>
        <LiveMarkets />
        <div className="landing-more"><Link className="text-link" href="/app/markets">See all markets</Link></div>
      </div></section>
      <section className="landing-section landing-steps" id="how-it-works"><div className="wrap">
        <h2>From your trades to your card.</h2>
        <ol className="steps">
          <li><h3>Connect your wallet</h3><p>Import your transaction history with a signature that proves you own the wallet.</p></li>
          <li><h3>See what&apos;s safe to spend</h3><p>Choose your tax rates. Tare subtracts the tax you owe from the USDC and USDT you hold.</p></li>
          <li><h3>Load your virtual card</h3><p>Pay with USDC from your own wallet, then spend online or with Apple Pay and Google Pay, depending on the card.</p></li>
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
    </main>
    <footer className="landing-footer"><div className="wrap"><Logo /><span>Know what&apos;s yours to spend.</span>
      <div className="actions"><Link href="/app/markets">Markets</Link><Link href="/app/records">Tax records</Link><Link href="/app/cards">Virtual card</Link><Link href="/privacy">Privacy</Link></div>
    </div></footer>
  </div>;
}
