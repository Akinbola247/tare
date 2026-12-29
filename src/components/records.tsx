"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { annualTaxes, COUNTRIES, countryOf, taxYear, yearLabel } from "@/lib/tax";
import { amount, api, date, money, short } from "@/lib/format";
import type { LedgerRow, TransferLabel } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { ConnectPrompt, useSession } from "./session";
import { SyncHistory } from "./sync";
import { ErrorBox, explorer, Loading, Modal, PageHead, Row } from "./ui";

const kinds: Record<string, string> = {
  swap: "Swap", incoming: "Received", outgoing: "Sent", failed: "Failed", other: "Other",
};
const labels: Record<TransferLabel, string> = {
  own: "Transfer between my wallets", payment: "Payment", gift: "Gift", airdrop: "Airdrop or reward",
};

function EditRecord({ row, close }: { row: LedgerRow; close: () => void }) {
  const { ledger, network } = useSession();
  const [label, setLabel] = useState<TransferLabel | "">(row.label ?? "");
  const [value, setValue] = useState(row.valueUsd == null ? "" : String(row.valueUsd));
  const initialAcquired = row.acquired != null ? new Date(row.acquired * 1000).toISOString().slice(0, 10) : "";
  const [acquired, setAcquired] = useState(initialAcquired);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const transfer = row.kind === "incoming" || row.kind === "outgoing";

  async function save(clear = false) {
    setBusy(true); setError(null);
    try {
      await api("annotate", {
        signature: row.signature,
        ...(label ? { label } : {}),
        ...(clear ? { valueUsd: null } : value !== "" && Number(value) !== row.valueUsd ? { valueUsd: Number(value) } : {}),
        ...(row.kind === "incoming" && acquired !== initialAcquired ? { acquired: acquired ? Date.parse(acquired + "T00:00:00Z") / 1000 : null } : {}),
      });
      ledger.reload(); close();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <Modal title="Review transaction" onClose={close}>
    <form className="stack" onSubmit={e => { e.preventDefault(); void save(); }}>
      <dl className="rows">
        <Row label="Date">{date(row.time)}</Row>
        <Row label="Type">{kinds[row.kind]}</Row>
        <Row label="Transaction"><a href={explorer(row.signature, network)} target="_blank" rel="noreferrer">{short(row.signature)}</a></Row>
        <Row label="Value source">{row.valueSource ?? "Unavailable"}</Row>
      </dl>
      {transfer && <label className="field">Transfer classification
        <select value={label} onChange={e => setLabel(e.target.value as TransferLabel | "")}>
          <option value="" disabled>Choose a classification</option>
          {Object.entries(labels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>}
      {row.kind !== "failed" && <label className="field">Total transaction value (USD)
        <input type="number" min="0" step="any" value={value} onChange={e => setValue(e.target.value)} placeholder="Enter historical value" />
      </label>}
      {row.kind === "incoming" && <label className="field">Original acquisition date (optional)
        <input type="date" value={acquired} max={new Date(row.time * 1000).toISOString().slice(0, 10)} onChange={e => setAcquired(e.target.value)} />
      </label>}
      <p className="muted small">Use the value at the time of the transaction. Tare applies a single value to this transaction; incoming transfers use that value as the cost of the received assets.</p>
      <ErrorBox error={error} />
      <div className="actions"><button className="btn" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
        {row.valueSource === "manual" && <button type="button" className="btn secondary" disabled={busy} onClick={() => void save(true)}>Restore original value</button>}</div>
    </form>
  </Modal>;
}

export function Records() {
  const { wallet, ledger, network } = useSession();
  const [selectedYear, setYear] = useState<string | null>(null);
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [editing, setEditing] = useState<LedgerRow | null>(null);
  const [visible, setVisible] = useState(50);
  const data = ledger.data;
  const country = countryOf(data?.settings);
  const currentYear = taxYear(new Date().getTime() / 1000, country);
  const year = selectedYear ?? currentYear;
  const tokens = useMemo(() => new Map((data?.tokens ?? []).map(t => [t.mint, t])), [data]);
  const rows = useMemo(() => (data?.rows ?? []).filter(r =>
    (year === "all" || taxYear(r.time, country) === year) &&
    (kind === "all" || r.kind === kind) && (!reviewOnly || r.incomplete) &&
    (!query || [r.signature, r.kind, ...r.changes.flatMap(c => [c.mint, tokens.get(c.mint)?.symbol ?? ""])]
      .join(" ").toLowerCase().includes(query.toLowerCase()))), [data, year, kind, query, reviewOnly, tokens, country]);

  if (!wallet) return <><PageHead title="Tax records" description="Track your cost basis, realized gains, and estimated taxes." /><ConnectPrompt />
    <p className="muted"><Link className="text-link" href="/#tax-review">Review a public wallet without signing in</Link></p></>;
  const years = [...new Set([currentYear, "2026", ...Object.keys(data?.years ?? {}), ...(year !== "all" ? [year] : [])])].sort().reverse();
  const summaries = year === "all" ? Object.values(data?.years ?? {}) : data?.years[year] ? [data.years[year]] : [];
  const sum = (key: "gain" | "sales" | "fees" | "income" | "incomplete") => summaries.reduce((s, y) => s + y[key], 0);
  const annual = data ? annualTaxes(data.years, data.settings) : null;
  const tax = annual == null ? null : Object.values(annual).filter(a => year === "all" || a.year === year).reduce((s, a) => s + a.tax, 0);
  const params = new URLSearchParams({ network, year, kind, ...(query ? { q: query } : {}), ...(reviewOnly ? { review: "1" } : {}) });

  return <>
    <PageHead title="Tax records" description={network === "devnet" ? "Devnet records for your Tare test transactions. These are separate from your mainnet records." : "Track your cost basis, realized gains, and estimated taxes."}>
      {data && <>
        <a className="btn secondary" href={`/api/export?${params}`}><Download size={17} />Export CSV</a>
        {year !== "all" && <a className="btn secondary" href={`/api/export?${new URLSearchParams({ network, year })}`}><Download size={17} />Export full year</a>}
      </>}
    </PageHead>
    <ErrorBox error={ledger.error} retry={ledger.reload} />
    {ledger.loading && <Loading text="Loading your records…" />}
    {data && <>
      <section className="panel"><SyncHistory /></section>
      <div className="stats-grid">
        <div className="stat dark-stat"><span>Suggested tax reserve</span><strong>{money(tax)}</strong>
          {data.settings.taxRate == null && <small>Set your tax rate above</small>}</div>
        <div className="stat"><span>Realized gain / loss</span><strong>{money(sum("gain"))}</strong></div>
        <div className="stat"><span>Recorded income</span><strong>{money(sum("income"))}</strong></div>
        <div className="stat"><span>Network fees</span><strong>{money(sum("fees"))}</strong></div>
      </div>
      {country !== "custom" && <section className="panel">
        <h2>{COUNTRIES[country].name} tax breakdown</h2>
        <dl className="rows">
          {["US", "DE", "AU"].includes(country) && <>
            <Row label="Short-term gain / loss">{money(summaries.reduce((s, y) => s + (y.shortGain ?? 0), 0))}</Row>
            <Row label="Long-term gain / loss">{money(summaries.reduce((s, y) => s + (y.longGain ?? 0), 0))}</Row>
            {summaries.some(y => Math.abs(y.unknownGain ?? 0) > 0.000001) &&
              <Row label="Gain / loss with unknown acquisition date">{money(summaries.reduce((s, y) => s + (y.unknownGain ?? 0), 0))}</Row>}
          </>}
          <Row label="Estimated tax" total>{money(tax)}</Row>
        </dl>
        <p className="muted small">{COUNTRIES[country].description}</p>
      </section>}
      {(sum("incomplete") > 0 || !data.sync.complete && data.sync.started) && <div className="notice">
        These totals cover recorded values only. {sum("incomplete") > 0 && `${sum("incomplete")} transactions need review. `}
        {!data.sync.complete && "Import older transactions to complete your history."}
      </div>}
      <section className="panel">
        <div className="toolbar">
          <input aria-label="Search transactions" placeholder="Search asset or transaction" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="actions">
            <select aria-label="Year" value={year} onChange={e => setYear(e.target.value)}><option value="all">All years</option>
              {years.map(y => <option key={y} value={y}>{yearLabel(y, country)}</option>)}</select>
            <select aria-label="Transaction type" value={kind} onChange={e => setKind(e.target.value)}>
              <option value="all">All transactions</option>{Object.entries(kinds).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
            <label className="check"><input type="checkbox" checked={reviewOnly} onChange={e => setReviewOnly(e.target.checked)} />Needs review</label>
          </div>
        </div>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Transaction</th><th className="right">Value</th><th className="right hide-mobile">Network fee</th>
            <th className="right">Gain / loss</th><th className="right">Record</th></tr></thead>
          <tbody>{rows.slice(0, visible).map(r => <tr key={r.signature}>
            <td>{date(r.time)}</td>
            <td><strong>{kinds[r.kind]}</strong>{r.changes.map(c => <small className="block" key={c.mint}>
              {c.amount > 0 ? "+" : "−"}{amount(Math.abs(c.amount))} {tokens.get(c.mint)?.symbol || short(c.mint)}</small>)}
              {r.label && <small className="block muted">{labels[r.label]}</small>}
              {["US", "DE", "AU"].includes(country) && r.disposals && r.disposals.length > 0 && <small className="block muted">
                {[...new Set(r.disposals.map(d => d.term === "long" ? "Long-term" : d.term === "short" ? "Short-term" : "Acquisition date unknown"))].join(", ")}</small>}</td>
            <td className="right">{money(r.valueUsd)}</td>
            <td className="right hide-mobile">{r.feeUsd != null ? money(r.feeUsd) : `${amount(r.feeSol)} SOL`}</td>
            <td className={`right ${r.gain == null ? "" : r.gain >= 0 ? "gain" : "loss"}`}>{money(r.gain)}</td>
            <td className="right"><button className="text-button" onClick={() => setEditing(r)}>{r.incomplete ? "Review" : "Edit"}</button></td>
          </tr>)}</tbody>
        </table></div> : <div className="empty"><h2>{data.rows.length ? "No matching transactions" : "No transactions imported"}</h2>
          <p>{data.rows.length ? "Change the filters to see other transactions." : "Import your wallet history to build your tax records."}</p></div>}
        {rows.length > visible && <div className="table-footer"><button className="btn secondary" onClick={() => setVisible(v => v + 50)}>Show more</button></div>}
      </section>
      <p className="footnote">{country === "custom" ? "Estimates use a flat rate on annual net realized gains and recorded income." : `Estimates follow the ${COUNTRIES[country].name} tax profile.`} USDC and USDT are valued at $1. Tax rules vary by country; share your export with a tax professional. No tax is deducted automatically.</p>
    </>}
    {editing && <EditRecord row={editing} close={() => setEditing(null)} />}
  </>;
}
