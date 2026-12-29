"use client";

import { COUNTRIES, countryOf, normalizeSettings } from "@/lib/tax";
import type { Country, Settings } from "@/lib/types";

export interface TaxDraft {
  country: Country;
  rate: string;
  longRate: string;
  method: Settings["method"];
}

export function taxDraft(settings?: Settings | null): TaxDraft {
  return {
    country: countryOf(settings),
    rate: settings?.taxRate?.toString() ?? "",
    longRate: settings?.longTermRate?.toString() ?? "",
    method: settings?.method ?? "average",
  };
}

function valid(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

export function draftSettings(d: TaxDraft): Settings {
  return normalizeSettings({
    country: d.country,
    taxRate: valid(d.rate),
    longTermRate: valid(d.longRate),
    method: d.method,
  });
}

export function TaxProfileFields({ value, onChange }: { value: TaxDraft; onChange: (value: TaxDraft) => void }) {
  const profile = COUNTRIES[value.country];
  const fixed = value.country === "IN" || value.country === "AE";

  function choose(country: Country) {
    const p = COUNTRIES[country];
    onChange({
      country,
      rate: p.rate != null ? String(p.rate) : value.country === "IN" || value.country === "AE" ? "" : value.rate,
      longRate: country === "US" ? value.longRate : "",
      method: p.method,
    });
  }

  return <>
    <label className="field">Country for tax estimates
      <select value={value.country} onChange={e => choose(e.target.value as Country)}>
        {(Object.keys(COUNTRIES) as Country[]).map(c => <option key={c} value={c}>{COUNTRIES[c].name}</option>)}
      </select>
    </label>
    <div className={value.country === "US" ? "form-grid" : "stack"}>
      {value.country === "GB" ? <label className="field">Capital gains tax rate (%)
        <select required value={value.rate} onChange={e => onChange({ ...value, rate: e.target.value })}>
          <option value="">Choose your rate</option><option value="18">18%</option><option value="24">24%</option>
          {value.rate && !["18", "24"].includes(value.rate) && <option value={value.rate}>{value.rate}%</option>}
        </select>
      </label> : <label className="field">{value.country === "US" ? "Short-term and income tax rate (%)" : "Estimated tax rate (%)"}
        <input type="number" min="0" max="100" step="0.01" value={value.rate} readOnly={fixed}
          onChange={e => onChange({ ...value, rate: e.target.value })} placeholder="Enter your rate" />
      </label>}
      {value.country === "US" && <label className="field">Long-term capital gains rate (%)
        <select value={value.longRate} onChange={e => onChange({ ...value, longRate: e.target.value })}>
          <option value="">Choose your rate</option>
          <option value="0">0%</option><option value="15">15%</option><option value="20">20%</option>
        </select>
      </label>}
    </div>
    <label className="field">Cost basis method
      <select value={value.method} disabled={profile.methods.length === 1}
        onChange={e => onChange({ ...value, method: e.target.value as Settings["method"] })}>
        {profile.methods.map(m => <option key={m} value={m}>{m === "average" ? "Average cost" : "First in, first out (FIFO)"}</option>)}
      </select>
    </label>
    <p className="muted small">{profile.description} {profile.source &&
      <a className="text-link" href={profile.source} target="_blank" rel="noreferrer">View tax guidance</a>}</p>
  </>;
}
