"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Share2 } from "lucide-react";
import { buildLedger } from "@/lib/accounting";
import { downloadCsv, ledgerCsv } from "@/lib/export";
import { amount, api, date, isAddress, money, short } from "@/lib/format";
import { annualTaxes, countryOf, taxYear, yearLabel } from "@/lib/tax";
import { EXAMPLE_RATES, EXAMPLE_WALLET, exampleAnnotations, exampleBalance, exampleEvents, exampleTokens } from "@/lib/example";
import { safeToSpend } from "@/lib/spend";
import { STABLES, type Annotation, type ChainEvent, type LedgerRow, type Token, type TransferLabel } from "@/lib/types";
import { reportReview, reportReviewStart } from "@/lib/usage";
import { errorMessage } from "@/lib/wallets";
import type { WalletData } from "./session";
import { SharePicture } from "./share";
import { draftSettings, taxDraft, TaxProfileFields } from "./tax-profile";
import { ErrorBox, explorer, Modal, Row, sleep, useResource } from "./ui";

interface ReviewData {
  wallet: string;
  events: ChainEvent[];
  tokens: Pick<Token, "mint" | "symbol">[];
  sync: { started: boolean; complete: boolean; pending: number; updatedAt: number | null };
  failure: string | null;
}

const kinds: Record<string, string> = { swap: "Swap", incoming: "Received", outgoing: "Sent", failed: "Failed", other: "Other" };
const labels: Record<TransferLabel, string> = {
  own: "Transfer between my wallets", payment: "Payment", gift: "Gift", airdrop: "Airdrop or reward",
};

function PublicEdit({ row, annotation, close, save }: {
  row: LedgerRow; annotation: Annotation; close: () => void; save: (a: Annotation) => void;
}) {
  const [label, setLabel] = useState<TransferLabel | "">(annotation.label ?? "");
  const [value, setValue] = useState(annotation.valueUsd == null ? "" : String(annotation.valueUsd));
  const [acquired, setAcquired] = useState(annotation.acquired == null ? "" : new Date(annotation.acquired * 1000).toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);
  return <Modal title="Review transaction" onClose={close}>
    <form className="stack" onSubmit={e => {
      e.preventDefault();
      const next: Annotation = {};
      if (label) next.label = label;
      if (value !== "") {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) { setError("Enter a value of zero or more."); return; }
        next.valueUsd = n;
      }
      if (acquired) {
        const t = Date.parse(acquired + "T00:00:00Z") / 1000;
        if (!Number.isFinite(t) || t > row.time) { setError("The acquisition date cannot be after this transaction."); return; }
        next.acquired = t;
      }
      save(next);
    }}>
      <dl className="rows">
        <Row label="Date">{date(row.time)}</Row>
        <Row label="Recorded value">{money(row.valueUsd)}</Row>
      </dl>
      {(row.kind === "incoming" || row.kind === "outgoing") && <label className="field">Transfer classification
        <select value={label} onChange={e => setLabel(e.target.value as TransferLabel | "")}>
          <option value="">Choose a classification</option>
          {Object.entries(labels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>}
      <label className="field">{row.kind === "incoming" ? "Original cost (USD, optional)" : "Corrected value (USD, optional)"}
        <input type="number" min="0" step="any" value={value} onChange={e => setValue(e.target.value)} placeholder="Use the recorded value" />
      </label>
      {row.kind === "incoming" && <label className="field">Original acquisition date (optional)
        <input type="date" value={acquired} max={new Date(row.time * 1000).toISOString().slice(0, 10)} onChange={e => setAcquired(e.target.value)} />
      </label>}
      <p className="muted small">Your corrections are saved only in this browser.</p>
      <ErrorBox error={error} />
      <button className="btn">Save changes</button>
    </form>
  </Modal>;
}

const exampleReview: ReviewData = {
  wallet: EXAMPLE_WALLET, events: exampleEvents, tokens: exampleTokens, failure: null,
  sync: { started: true, complete: true, pending: 0, updatedAt: null },
};

/** Remount with a new key to open the example from elsewhere on the page. */
export function TaxReview({ startWithExample = false }: { startWithExample?: boolean }) {
  const [input, setInput] = useState("");
  const [data, setData] = useState<ReviewData | null>(startWithExample ? exampleReview : null);
  const [draft, setDraft] = useState(() => taxDraft(startWithExample ? EXAMPLE_RATES : { country: "US", taxRate: null, longTermRate: null, method: "fifo" }));
  const [annotations, setAnnotations] = useState<Record<string, Annotation>>(startWithExample ? exampleAnnotations : {});
  const [sharing, setSharing] = useState(false);
  const [year, setYear] = useState("2026");
  const [filter, setFilter] = useState<"all" | "sales" | "review">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<LedgerRow | null>(null);
  const [visible, setVisible] = useState(25);
  const stop = useRef(false);
  const results = useRef<HTMLDivElement>(null);
  const [profileOpen, setProfileOpen] = useState(!startWithExample);
  const example = data?.wallet === EXAMPLE_WALLET;
  const wallet = useResource<WalletData>(data?.sync.complete && !example ? `wallet?address=${data.wallet}` : null);

  useEffect(() => () => { stop.current = true; }, []);
  useEffect(() => { if (startWithExample) results.current?.scrollIntoView(); }, [startWithExample]);

  const settings = useMemo(() => draftSettings(draft), [draft]);
  const country = countryOf(settings);
  const ledger = useMemo(() => data ? buildLedger(data.events, annotations, settings) : null, [data, annotations, settings]);
  const taxes = useMemo(() => ledger ? annualTaxes(ledger.years, settings) : null, [ledger, settings]);
  const symbols = useMemo(() => new Map((data?.tokens ?? []).map(t => [t.mint, t.symbol])), [data]);
  const yearRows = useMemo(() => (ledger?.rows ?? []).filter(r => year === "all" || taxYear(r.time, country) === year), [ledger, year, country]);
  const rows = yearRows.filter(r => filter === "all" || (filter === "review" ? r.incomplete : r.gain != null || Boolean(r.disposals?.length)));

  async function run(wallet: string, resume: boolean) {
    setBusy(true); setError(null); stop.current = false;
    let mode: "start" | "older" = resume ? "older" : "start";
    let retries = 0;
    let latest: ReviewData | null = null;
    try {
      for (let i = 0; i < 100 && !stop.current; i++) {
        const result = await api<ReviewData>("review", { address: wallet, mode });
        latest = result;
        setData(previous => ({
          ...result,
          tokens: result.tokens.length ? result.tokens : previous?.wallet === wallet ? previous.tokens : [],
        }));
        if (result.failure) {
          if (retries < 3 && (result.failure.includes("not yet available from Solana") || result.failure.includes("already syncing"))) {
            retries++;
            await sleep(2500 * retries);
            mode = "older";
            continue;
          }
          throw new Error(result.failure);
        }
        retries = 0;
        if (result.sync.complete) { reportReview("review_completed"); break; }
        mode = "older";
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (latest && !latest.sync.complete) {
        try {
          const result = await api<ReviewData>("review", { address: wallet, mode: "read" });
          setData(result);
        } catch { /* keep the transactions already loaded */ }
      }
      setBusy(false);
    }
  }

  function openExample() {
    setData(exampleReview); setAnnotations(exampleAnnotations); setDraft(taxDraft(EXAMPLE_RATES));
    setInput(""); setError(null); setYear("2026"); setFilter("all"); setProfileOpen(false);
    setTimeout(() => results.current?.scrollIntoView(), 0);
  }

  function start() {
    const wallet = input.trim();
    if (!isAddress(wallet)) { setError("Enter a valid Solana wallet address."); return; }
    // The example's rates are not the visitor's own.
    if (example) { setDraft(taxDraft({ ...EXAMPLE_RATES, taxRate: null, longTermRate: null })); setProfileOpen(true); }
    if (data?.wallet !== wallet) {
      setData(null);
      let saved: Record<string, Annotation> = {};
      try { saved = JSON.parse(localStorage.getItem("tare-review:" + wallet) || "{}") || {}; } catch { /* start without corrections */ }
      setAnnotations(saved);
      setVisible(25);
      setFilter("all");
    }
    reportReviewStart();
    void run(wallet, false);
  }

  function clear() {
    if (example) { setDraft(taxDraft({ ...EXAMPLE_RATES, taxRate: null, longTermRate: null })); setProfileOpen(true); }
    else if (data) {
      try { localStorage.removeItem("tare-review:" + data.wallet); } catch { /* storage may be unavailable */ }
    }
    setData(null); setAnnotations({}); setInput(""); setError(null);
  }

  const summaries = ledger ? year === "all" ? Object.values(ledger.years) : ledger.years[year] ? [ledger.years[year]] : [] : [];
  const sum = (key: "gain" | "sales" | "fees" | "income" | "incomplete" | "shortGain" | "longGain" | "unknownGain") =>
    summaries.reduce((s, y) => s + (y[key] ?? 0), 0);
  const tax = taxes ? Object.values(taxes).filter(t => year === "all" || t.year === year).reduce((s, t) => s + t.tax, 0) : null;
  const balance = example ? exampleBalance
    : wallet.data ? wallet.data.holdings.filter(h => STABLES.has(h.mint)).reduce((s, h) => s + (h.value ?? 0), 0) : null;
  const safe = balance != null && tax != null ? safeToSpend(balance, tax) : null;
  const period = year === "all" ? "all years" : yearLabel(year, country);
  const years = [...new Set(["2026", ...Object.keys(ledger?.years ?? {})])].sort().reverse();

  return <section className="landing-section tax-review" id="tax-review">
    <div className="wrap">
      <div className="intro">
        <h2>Free 2026<br />wallet tax review.</h2>
        <p>Enter any Solana wallet address to see its realized gains, losses, and estimated taxes. Download the records for yourself or your accountant. No account or wallet connection needed.</p>
      </div>
      <div className="panel stack">
        <form className="review-form" onSubmit={e => { e.preventDefault(); start(); }}>
          <label className="field">Solana mainnet wallet address
            <input value={input} onChange={e => setInput(e.target.value)} placeholder="Paste a public wallet address" spellCheck={false} autoComplete="off" disabled={busy} />
          </label>
          <button className="btn" disabled={busy}>{busy ? "Reviewing wallet…" : "Review my 2026 taxes"}</button>
          <button type="button" className="btn secondary" disabled={busy} onClick={openExample}>Try an example</button>
        </form>
        <details className="review-settings" open={profileOpen} onToggle={e => setProfileOpen(e.currentTarget.open)}>
          <summary>Tax country and rates</summary>
          <div className="review-profile"><TaxProfileFields value={draft} onChange={setDraft} /></div>
        </details>
        <ErrorBox error={error} />
        {busy && <div className="between wrap-flex">
          <p role="status" className="muted">Reading Solana mainnet transactions… {data?.events.length ?? 0} loaded. Wallets with a long history can take several minutes.</p>
          <button type="button" className="btn secondary" onClick={() => { stop.current = true; }}>Pause review</button>
        </div>}
      </div>

      {data && ledger && <div ref={results} className="stack review-results" data-testid="tax-review-results">
        <div className="between wrap-flex">
          <div>
            <h3>{example ? "Example tax review" : `Tax review for ${short(data.wallet)}`}</h3>
            <p className="muted small">{example ? "Made-up trades and rates that show what a finished review looks like." : <>{data.events.length} transactions loaded from Solana mainnet.</>}
              {example ? "" : data.sync.complete ? " Wallet history is complete." : busy ? "" : " Wallet history is incomplete."}</p>
          </div>
          <div className="actions">
            <select aria-label="Tax review year" value={year} onChange={e => { setYear(e.target.value); setVisible(25); }}>
              <option value="all">All years</option>
              {years.map(y => <option key={y} value={y}>{yearLabel(y, country)}</option>)}
            </select>
            {!busy && !data.sync.complete && <button className="btn secondary" onClick={() => void run(data.wallet, true)}>Continue review</button>}
            <button className="btn" onClick={() => {
              downloadCsv(ledgerCsv(yearRows, symbols, settings, "mainnet"), `tare-${year}-${example ? "example" : "tax-review"}.csv`);
              if (!example) reportReview("review_exported");
            }}>
              <Download size={17} />Download CSV</button>
            {tax != null && data.sync.complete && (example || balance != null || wallet.error) &&
              <button className="btn secondary" onClick={() => setSharing(true)}><Share2 size={17} />Share picture</button>}
            {!busy && <button className="text-button" onClick={clear}>Clear review</button>}
          </div>
        </div>

        {data.sync.complete && <div className="spend-hero">
          <div><span>Safe to spend</span><strong data-testid="review-safe">{money(safe)}</strong>
            <small>{tax == null ? "Enter your tax rates above to see this." : wallet.error ? "This wallet's balance could not be loaded." :
              sum("incomplete") > 0 ? "This can change once every transaction is reviewed." : "What's left after your estimated tax."}</small></div>
          <dl className="rows">
            <Row label="USDC and USDT in this wallet">{money(balance)}</Row>
            <Row label={`Estimated tax for ${period}`}>{tax ? `−${money(tax)}` : money(tax)}</Row>
            <Row label="Yours to spend" total>{money(safe)}</Row>
          </dl>
          {example ? <a className="btn light" href="#card-demo">Try it on a test card</a> :
            <Link className="btn light" href={safe ? `/app/cards?amount=${(Math.floor(safe * 100) / 100).toFixed(2)}` : "/app/cards"}>Load it on a virtual card</Link>}
        </div>}

        <div className="stats-grid">
          <div className="stat"><span>Estimated tax</span><strong>{money(tax)}</strong>
            {tax == null && <small>Enter your tax rates above</small>}</div>
          <div className="stat"><span>Realized gain / loss</span><strong>{money(sum("gain"))}</strong></div>
          <div className="stat"><span>Sales and swaps</span><strong>{money(sum("sales"))}</strong></div>
          <div className="stat"><span>Network fees</span><strong>{money(sum("fees"))}</strong></div>
        </div>

        {(!data.sync.complete || sum("incomplete") > 0) && <div className="notice">
          <div>{!data.sync.complete && "This is a partial review. Earlier transactions may be needed to calculate the original cost of assets. "}
            {sum("incomplete") > 0 && <>{sum("incomplete") === 1 ? "1 transaction needs" : `${sum("incomplete")} transactions need`} review.{" "}
              <button type="button" className="text-button" onClick={() => setFilter("review")}>Show what to review</button></>}</div>
        </div>}

        <div className="panel">
          <dl className="rows">
            {["US", "DE", "AU"].includes(country) && <>
              <Row label="Short-term gain / loss">{money(sum("shortGain"))}</Row>
              <Row label="Long-term gain / loss">{money(sum("longGain"))}</Row>
              {Math.abs(sum("unknownGain")) > 0.000001 && <Row label="Gain / loss with unknown acquisition date">{money(sum("unknownGain"))}</Row>}
            </>}
            <Row label="Recorded income">{money(sum("income"))}</Row>
          </dl>
        </div>

        <div className="panel">
          <div className="toolbar">
            <h3>Transactions</h3>
            <select aria-label="Filter tax review transactions" value={filter} onChange={e => { setFilter(e.target.value as typeof filter); setVisible(25); }}>
              <option value="all">All transactions</option>
              <option value="sales">Sales and taxable payments</option>
              <option value="review">Needs review</option>
            </select>
          </div>
          {rows.length ? <div className="table-wrap"><table>
            <thead><tr><th>Date</th><th>Transaction</th><th className="right">Value</th><th className="right">Cost basis</th><th className="right">Gain / loss</th><th className="right">Record</th></tr></thead>
            <tbody>{rows.slice(0, visible).map(r => <tr key={r.signature}>
              <td>{date(r.time)}</td>
              <td>{example ? <strong>{kinds[r.kind]}</strong> : <a href={explorer(r.signature, "mainnet")} target="_blank" rel="noreferrer"><strong>{kinds[r.kind]}</strong></a>}
                {r.changes.map(c => <small className="block" key={c.mint}>{c.amount > 0 ? "+" : "−"}{amount(Math.abs(c.amount))} {symbols.get(c.mint) || short(c.mint)}</small>)}
                {r.label && <small className="block muted">{labels[r.label]}</small>}
              </td>
              <td className="right">{money(r.valueUsd)}</td>
              <td className="right">{money(r.basis)}</td>
              <td className={`right ${r.gain == null ? "" : r.gain >= 0 ? "gain" : "loss"}`}>{money(r.gain)}</td>
              <td className="right">{r.kind !== "failed" && <button className="text-button" onClick={() => setEditing(r)}>{r.incomplete ? "Review" : "Edit"}</button>}</td>
            </tr>)}</tbody>
          </table></div> : <div className="empty">{busy ? "Loading transactions…" : "No matching transactions for this period."}</div>}
          {rows.length > visible && <div className="table-footer"><button className="btn secondary" onClick={() => setVisible(v => v + 50)}>Show more</button></div>}
        </div>
        <p className="footnote">These are estimates in USD{example ? "" : " based on public Solana mainnet activity"}. Gains with an unknown acquisition date are estimated at your short-term rate where holding periods apply. USDC and USDT are valued at $1. Share your export with a tax professional before filing. To keep corrections with your account, <Link className="text-link" href="/app/records">sign in to Tare</Link>.</p>
      </div>}
    </div>
    {editing && data && <PublicEdit row={editing} annotation={annotations[editing.signature] ?? {}} close={() => setEditing(null)} save={a => {
      const next = { ...annotations, [editing.signature]: a };
      setAnnotations(next);
      if (!example) try { localStorage.setItem("tare-review:" + data.wallet, JSON.stringify(next)); } catch { /* keep corrections for this visit */ }
      setEditing(null);
    }} />}
    {sharing && tax != null && <SharePicture close={() => setSharing(false)} data={{
      year: period, tax, gain: sum("gain"), safe, balance, trades: yearRows.filter(r => r.kind === "swap").length, example,
    }} />}
  </section>;
}
