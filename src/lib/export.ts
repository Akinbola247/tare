import { csvCell } from "./format";
import { COUNTRIES, countryOf, taxYear } from "./tax";
import type { LedgerRow, Settings } from "./types";

export function ledgerCsv(rows: LedgerRow[], symbols: Map<string, string>, settings: Settings, network: string): string {
  const lines: unknown[][] = [[
    "Date UTC", "Signature", "Type", "Asset changes", "Value USD", "Value source",
    "Network fee SOL", "Network fee USD", "Cost basis USD", "Realized gain USD", "Transfer label", "Needs review", "Network",
    "Tax profile", "Tax year", "Acquisition dates UTC", "Short-term gain USD", "Long-term gain USD", "Unknown holding period gain USD",
  ]];
  for (const r of rows) {
    const term = (t: string) => {
      const ds = (r.disposals ?? []).filter(d => d.term === t);
      if (!ds.length) return "";
      if (ds.some(d => d.gain == null)) return "";
      return ds.reduce((s, d) => s + (d.gain ?? 0), 0);
    };
    lines.push([
      new Date(r.time * 1000).toISOString(), r.signature, r.kind,
      r.changes.map(c => `${c.amount} ${symbols.get(c.mint) || c.mint} (${c.mint})`).join("; "),
      r.valueUsd, r.valueSource, r.feeSol, r.feeUsd, r.basis, r.gain, r.label || "", r.incomplete ? "yes" : "no", network,
      COUNTRIES[countryOf(settings)].name, taxYear(r.time, countryOf(settings)),
      [...new Set((r.disposals ?? []).map(d => d.acquired == null ? "Unknown" : new Date(d.acquired * 1000).toISOString().slice(0, 10)))].join("; "),
      term("short"), term("long"), term("unknown"),
    ]);
  }
  return lines.map(l => l.map(csvCell).join(",")).join("\r\n");
}

export function downloadCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
