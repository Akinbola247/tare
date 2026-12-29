import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLedger } from "../../src/lib/accounting";
import { annualTaxes, holdingTerm, normalizeSettings, profileSale, saleDisposals, taxYear } from "../../src/lib/tax";
import { reservePlan, type ReserveData } from "../../src/lib/reserve-plan";
import { SOL, USDC, type ChainEvent, type Settings } from "../../src/lib/types";

const at = (s: string) => Date.parse(s + "T12:00:00Z") / 1000;
function swap(i: number, day: string, sol: number, usd: number): ChainEvent {
  return {
    signature: String(i), slot: i, time: at(day), kind: "swap",
    changes: [{ mint: SOL, amount: sol }, { mint: USDC, amount: sol > 0 ? -usd : usd }],
    feeSol: 0, feeUsd: 0, valueUsd: usd, valueSource: "stablecoin",
  };
}
const us: Settings = { country: "US", method: "fifo", taxRate: 24, longTermRate: 15 };

test("US profile separates short-term and long-term gains", () => {
  const events = [
    swap(1, "2024-12-01", 1, 100),
    swap(2, "2026-11-01", 1, 200),
    swap(3, "2026-12-01", -2, 600),
  ];
  const l = buildLedger(events, {}, us);
  assert.equal(l.years["2026"].longGain, 200);
  assert.equal(l.years["2026"].shortGain, 100);
  assert.equal(annualTaxes(l.years, us)!["2026"].tax, 54);
  assert.equal(normalizeSettings({ ...us, method: "average" }).method, "fifo");
});

test("US holding period is long-term after more than one year", () => {
  assert.equal(holdingTerm(at("2025-06-01"), at("2026-06-01")), "short");
  assert.equal(holdingTerm(at("2025-06-01"), at("2026-06-02")), "long");
});

test("US losses offset gains and carry forward", () => {
  const events = [
    swap(1, "2025-01-01", 1, 5000),
    swap(2, "2025-02-01", -1, 1000),
    swap(3, "2026-01-01", 1, 100),
    swap(4, "2026-02-01", -1, 1600),
  ];
  const l = buildLedger(events, {}, us);
  const t = annualTaxes(l.years, us)!;
  assert.equal(t["2025"].tax, 0);
  assert.equal(t["2025"].carryShort, 1000);
  assert.equal(t["2026"].tax, 120);
});

test("US sale preview uses the lots being sold", () => {
  const l = buildLedger([swap(1, "2024-01-01", 1, 100), swap(2, "2026-11-01", 1, 200)], {}, us);
  const now = at("2026-12-01");
  const d = saleDisposals(l.positions[SOL], 1, 300, 100, us, now);
  assert.equal(d[0].term, "long");
  assert.equal(profileSale(l.years, us, 300, 100, d, now).tax, 30);
});

test("other country profiles apply their own rules", () => {
  const events = [
    swap(1, "2024-01-01", 1, 100),
    swap(2, "2026-01-01", -1, 300),
    swap(3, "2026-02-01", 1, 200),
    swap(4, "2026-03-01", -1, 100),
  ];
  const tax = (s: Settings) => Object.values(annualTaxes(buildLedger(events, {}, s).years, s)!).reduce((a, y) => a + y.tax, 0);
  assert.equal(tax({ country: "DE", method: "fifo", taxRate: 30 }), 0);
  assert.equal(tax({ country: "CA", method: "average", taxRate: 30 }), 15);
  assert.equal(tax({ country: "NG", method: "fifo", taxRate: 20 }), 20);
  assert.equal(tax({ country: "IN", method: "fifo", taxRate: 31.2 }), 62.4);
  assert.equal(tax({ country: "AE", method: "fifo", taxRate: 0 }), 0);
  assert.equal(taxYear(at("2026-04-05"), "GB"), "2025");
  assert.equal(taxYear(at("2026-04-06"), "GB"), "2026");
});

test("reserve includes previous years and subtracts reserved and paid money", () => {
  const events = [
    swap(1, "2025-01-01", 1, 100),
    swap(2, "2025-02-01", -1, 600),
    swap(3, "2026-01-01", 1, 100),
    swap(4, "2026-02-01", -1, 1100),
  ];
  const settings: Settings = { taxRate: 20, method: "fifo" };
  const l = buildLedger(events, {}, settings);
  const reserves: ReserveData = {
    balance: 0, transfers: [], reservedUsd: 120, pendingUsd: 0,
    payments: { "2025": 100 }, destination: null, warnings: [],
  };
  const p = reservePlan({ ...l, settings }, reserves)!;
  assert.equal(p.tax, 300);
  assert.equal(p.unpaid, 200);
  assert.equal(p.remaining, 80);
});
