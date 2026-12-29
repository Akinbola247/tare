import { test } from "node:test";
import assert from "node:assert/strict";
import { exceedsBalance, fromRaw, rawToDecimal } from "../../src/lib/format";
import { buildLedger } from "../../src/lib/accounting";
import { SOL, type ChainEvent } from "../../src/lib/types";

test("full balances compare exact token amounts", () => {
  assert.equal(exceedsBalance("1.653917", "1653917", 6), false);
  assert.equal(exceedsBalance("1.653918", "1653917", 6), true);
  assert.equal(exceedsBalance("1.653917000", "1653917", 6), false);
  assert.equal(exceedsBalance("1.653917001", "1653917", 6), true);
  assert.equal(exceedsBalance("", "0", 6), false);
  assert.equal(exceedsBalance("0.1", "0", 6), true);
  for (const raw of ["1", "999999", "1653917", "123456789012345678", "18446744073709551615"]) {
    for (const decimals of [0, 6, 9]) {
      assert.equal(exceedsBalance(rawToDecimal(raw, decimals), raw, decimals), false);
      assert.equal(exceedsBalance(rawToDecimal(BigInt(raw) + 1n, decimals), raw, decimals), true);
    }
  }
  assert.equal(exceedsBalance(String(fromRaw("1000000000", 9)), "1000000000", 9), false);
});

test("incoming transfers with several assets allocate each asset's value", () => {
  const other = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const event: ChainEvent = {
    signature: "multi", slot: 1, time: Date.UTC(2026, 0, 1) / 1000, kind: "incoming",
    changes: [{ mint: SOL, amount: 1, valueUsd: 60 }, { mint: other, amount: 10, valueUsd: 40 }],
    feeSol: 0, feeUsd: 0, valueUsd: 100, valueSource: "historical",
  };
  const ledger = buildLedger([event], { multi: { label: "airdrop" } }, { taxRate: 20, method: "fifo" });
  assert.equal(ledger.years["2026"].income, 100);
  assert.equal(ledger.positions[SOL].cost, 60);
  assert.equal(ledger.positions[other].cost, 40);
  const manual = buildLedger([event], { multi: { label: "airdrop", valueUsd: 200 } }, { taxRate: 20, method: "fifo" });
  assert.equal(manual.years["2026"].income, 200);
  assert.equal(manual.positions[SOL].cost, 120);
});
