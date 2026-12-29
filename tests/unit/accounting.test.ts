import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLedger, estimateSale, positionBasis } from "../../src/lib/accounting";
import { csvCell, isAddress, rawToDecimal, toRaw } from "../../src/lib/format";
import { SOL, USDC, type ChainEvent } from "../../src/lib/types";

const time = Date.UTC(2026, 0, 1) / 1000;
function swap(i: number, sol: number, usdc: number): ChainEvent {
  return {
    signature: String(i), slot: i, time: time + i, kind: "swap",
    changes: [{ mint: SOL, amount: sol }, { mint: USDC, amount: usdc }],
    feeSol: 0, feeUsd: 0, valueUsd: Math.abs(usdc), valueSource: "stablecoin",
  };
}

test("average and FIFO cost basis produce the expected realized gains", () => {
  const events = [swap(1, 1, -100), swap(2, 1, -200), swap(3, -1, 250)];
  const average = buildLedger(events, {}, { taxRate: 20, method: "average" });
  const fifo = buildLedger(events, {}, { taxRate: 20, method: "fifo" });
  assert.equal(average.years["2026"].gain, 100);
  assert.equal(fifo.years["2026"].gain, 150);
  assert.equal(positionBasis(fifo.positions[SOL], 1), 200);
});

test("unknown acquisition costs remain unknown", () => {
  const ledger = buildLedger([swap(1, -1, 100)], {}, { taxRate: 20, method: "average" });
  assert.equal(ledger.rows[0].gain, null);
  assert.equal(ledger.rows[0].incomplete, true);
});

test("tax estimates account for losses and unset rates", () => {
  assert.deepEqual(estimateSale(150, 100, 0, 20), { gain: 50, tax: 10, keep: 140 });
  assert.equal(estimateSale(50, 100, 0, 20).tax, 0);
  assert.equal(estimateSale(150, 100, 0, null).keep, null);
});

test("amounts convert without losing decimal precision", () => {
  assert.equal(toRaw("1.000000001", 9), "1000000001");
  assert.equal(rawToDecimal("1000000001", 9), "1.000000001");
  assert.throws(() => toRaw("0.0000001", 6));
  assert.throws(() => toRaw("-1", 6));
  assert.equal(isAddress(SOL), true);
  assert.equal(isAddress("invalid"), false);
});

test("CSV export escapes spreadsheet formulas", () => {
  assert.equal(csvCell("=1+1"), "\"'=1+1\"");
  assert.equal(csvCell(-2), '"-2"');
});
