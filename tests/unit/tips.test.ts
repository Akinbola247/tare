import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLedger } from "../../src/lib/accounting";
import { parseTransaction } from "../../src/lib/server/chain";
import { separateTip } from "../../src/lib/tips";
import { SOL, USDC, type ChainEvent } from "../../src/lib/types";

const wallet = "B9StWa8bZiJURAiCpV4YF5SV3rKktVtu2Hwsph6WTstd", TOKEN = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const balance = (accountIndex: number, mint: string, amount: number) => ({ accountIndex, mint, owner: wallet, uiTokenAmount: { amount: String(amount * 1e6), decimals: 6 } });
const swap = (usdc: number, token: number, sol: number, time: number) => parseTransaction({
  slot: time, blockTime: time,
  transaction: { signatures: [String(time)], message: { accountKeys: [wallet, "a", "b"], instructions: [{ programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" }] } },
  meta: {
    err: null, fee: 5000, preBalances: [1e9, 1, 1], postBalances: [1e9 - 5000 + sol * 1e9, 1, 1],
    preTokenBalances: [balance(1, USDC, 500), balance(2, TOKEN, 500)],
    postTokenBalances: [balance(1, USDC, 500 + usdc), balance(2, TOKEN, 500 + token)],
  },
}, wallet);

test("a swap with a SOL tip is a swap, and the tip is a cost", () => {
  const time = Date.UTC(2026, 5, 1) / 1000;
  const events = [swap(-20, 100, -0.001, time), swap(30, -100, -0.001, time + 60)]
    .map((e, i): ChainEvent => ({ ...e, feeUsd: 0.1, valueUsd: i ? 30 : 20, valueSource: "stablecoin" }));
  assert.deepEqual(events.map(e => [e.kind, e.changes.length]), [["swap", 2], ["swap", 2]]);
  assert.ok(Math.abs(events[0].feeSol - 0.001005) < 1e-9);
  const ledger = buildLedger(events, {}, { country: "US", taxRate: 24, longTermRate: 15, method: "fifo" });
  assert.equal(ledger.years["2026"].gain.toFixed(2), "9.80");
  assert.equal(ledger.years["2026"].incomplete, 0);
});

test("larger or incoming SOL amounts still need review", () => {
  assert.equal(swap(-20, 100, -0.5, 1).kind, "other");
  assert.equal(swap(-20, 100, 0.001, 1).kind, "other");
  assert.equal(separateTip([{ mint: SOL, amount: -0.001 }, { mint: USDC, amount: -1 }]).tip, 0);
});
