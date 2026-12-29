import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLedger } from "../../src/lib/accounting";
import { EXAMPLE_RATES, exampleAnnotations, exampleBalance, exampleEvents } from "../../src/lib/example";
import { cardTotal, largestLoad, safeToSpend } from "../../src/lib/spend";
import { annualTaxes } from "../../src/lib/tax";

const online = { topup_fee_percent: 3.8, topup_fixed_fee_usd: 0.1 };

test("safe to spend keeps back tax and never goes below zero", () => {
  assert.equal(safeToSpend(1000, 300), 700);
  assert.equal(safeToSpend(100, 300), 0);
  assert.equal(safeToSpend(100, -5), 100);
});

test("the suggested load and its fees stay within what is safe to spend", () => {
  assert.equal(cardTotal(10, online, 10.05).toFixed(2), "20.53");
  assert.equal(largestLoad(20.53, online, 10.05), 10);
  for (const budget of [15, 20.52, 99.99, 1234.56, 7000]) {
    const load = largestLoad(budget, online, 10.05);
    assert.ok(cardTotal(load, online, 10.05) <= budget + 1e-6);
    assert.ok(cardTotal(load + 0.01, online, 10.05) > budget);
  }
  assert.equal(largestLoad(5, online, 10.05), 0);
  assert.equal(largestLoad(1e6, online, 0), 10000);
});

test("the example review adds up", () => {
  const { years } = buildLedger(exampleEvents, exampleAnnotations, EXAMPLE_RATES);
  const y = years["2026"];
  assert.equal(y.incomplete, 1);
  assert.ok(y.shortGain! > 690 && y.shortGain! < 700 && y.longGain! > 1490 && y.longGain! < 1500);
  const tax = annualTaxes(years, EXAMPLE_RATES)!["2026"].tax;
  assert.ok(Math.abs(tax - (y.shortGain! * 0.24 + y.longGain! * 0.15)) < 0.01);
  assert.equal(exampleBalance, 7580.5);
});
