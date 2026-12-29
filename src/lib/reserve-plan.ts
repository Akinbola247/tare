import { annualTaxes } from "./tax";
import type { Settings, YearSummary } from "./types";

export interface ReserveTransfer {
  signature: string;
  destination: string;
  asset: string;
  amount: string;
  created: number;
  cluster: string;
  status?: "confirmed" | "pending" | "failed";
  valueUsd?: number | null;
}

export interface ReserveData {
  balance: number;
  transfers: ReserveTransfer[];
  reservedUsd: number;
  pendingUsd: number;
  payments: Record<string, number>;
  destination: string | null;
  warnings: string[];
}

export function reservePlan(
  ledger: { years: Record<string, YearSummary>; settings: Settings } | null | undefined,
  reserves: ReserveData | null | undefined,
) {
  if (!ledger) return null;
  const taxes = annualTaxes(ledger.years, ledger.settings);
  if (!taxes) return null;
  const years = Object.values(taxes).map(t => {
    const paid = Math.max(0, reserves?.payments?.[t.year] ?? 0);
    return { year: t.year, tax: t.tax, paid, unpaid: Math.max(0, t.tax - paid) };
  }).filter(t => t.tax > 0.000001 || t.paid > 0);
  const tax = years.reduce((s, y) => s + y.tax, 0);
  const paid = years.reduce((s, y) => s + Math.min(y.paid, y.tax), 0);
  const unpaid = years.reduce((s, y) => s + y.unpaid, 0);
  if (!reserves) return { years, tax, paid, unpaid, reserved: null, remaining: null, surplus: null };
  const reserved = Math.max(0, reserves.reservedUsd ?? 0);
  return {
    years, tax, paid, unpaid, reserved,
    remaining: Math.max(0, unpaid - reserved),
    surplus: Math.max(0, reserved - unpaid),
  };
}

export function reserveAmount(value: number): string {
  return (Math.ceil(Math.max(0, value) * 100 - 1e-8) / 100).toFixed(2);
}
