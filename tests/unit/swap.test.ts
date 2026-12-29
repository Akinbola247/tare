import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { assembleSwap, associatedAccount, feeFor, type JupiterBuild } from "../../src/lib/swap";
import { SOL, TOKEN_PROGRAM, USDC } from "../../src/lib/types";

const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const wallet = Keypair.generate().publicKey.toBase58(), feeWallet = Keypair.generate().publicKey.toBase58();
const build: JupiterBuild = {
  inAmount: "1", outAmount: "1", otherAmountThreshold: "1",
  computeBudgetInstructions: [{ programId: ComputeBudgetProgram.programId.toBase58(), accounts: [], data: Buffer.from(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10n ** 12n }).data).toString("base64") }],
  swapInstruction: { programId: JUPITER, accounts: [{ pubkey: wallet, isSigner: true, isWritable: true }], data: "AQ==" },
};
const assemble = (side: "buy" | "sell", openAccount: boolean) => TransactionMessage.decompile(assembleSwap({
  build, wallet, side, fee: { wallet: feeWallet, amount: 50_000n, openAccount }, blockhash: SOL, unitsConsumed: 200_000,
}).message).instructions;

test("fees round down and never exceed the stated rate", () => {
  assert.equal(feeFor(10_000_000n, 50), 50_000n);
  assert.equal(feeFor(199n, 50), 0n);
  assert.equal(feeFor(399n, 50), 1n);
});

test("buys pay the fee before the swap and sales pay it after", () => {
  for (const side of ["buy", "sell"] as const) {
    const instructions = assemble(side, false);
    const swap = instructions.findIndex(i => i.programId.toBase58() === JUPITER);
    const fee = instructions.findIndex(i => i.programId.toBase58() === TOKEN_PROGRAM);
    assert.equal(side === "buy" ? fee < swap : fee > swap, true);
    assert.equal(Buffer.from(instructions[fee].data).readBigUInt64LE(1), 50_000n);
    assert.equal(instructions[fee].keys[2].pubkey.toBase58(), associatedAccount(new PublicKey(feeWallet), new PublicKey(USDC)).toBase58());
  }
});

test("the fee account is opened only when needed", () => {
  assert.equal(assemble("sell", true).length, assemble("sell", false).length + 1);
});

test("priority fees are capped", () => {
  const [limit, price] = assemble("buy", false);
  const units = Buffer.from(limit.data).readUInt32LE(1), microLamports = Buffer.from(price.data).readBigUInt64LE(1);
  assert.equal(units, 260_000);
  assert.ok(BigInt(units) * microLamports <= 100_000n * 1_000_000n);
});

test("the trade that opens the fee account is still recorded as a swap", async () => {
  process.env.FEE_WALLET = feeWallet;
  const { parseTransaction } = await import("../../src/lib/server/chain");
  const token = (accountIndex: number, owner: string, mint: string, value: string) =>
    ({ accountIndex, owner, mint, uiTokenAmount: { amount: value, decimals: 6 } });
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const parsed = parseTransaction({
    slot: 1, blockTime: 1,
    transaction: { signatures: ["s"], message: { accountKeys: [wallet, "a", "b", "c"], instructions: [{ programId: JUPITER }] } },
    meta: {
      err: null, fee: 5000,
      preBalances: [1_000_000_000, 2039280, 2039280, 0], postBalances: [1_000_000_000 - 5000 - 2039280, 2039280, 2039280, 2039280],
      preTokenBalances: [token(1, wallet, USDC, "10000000"), token(2, wallet, JUP, "0")],
      postTokenBalances: [token(1, wallet, USDC, "0"), token(2, wallet, JUP, "40000000"), token(3, feeWallet, USDC, "50000")],
    },
  }, wallet);
  delete process.env.FEE_WALLET;
  assert.equal(parsed.kind, "swap");
  assert.deepEqual(parsed.changes.map(c => [c.mint, c.amount]), [[USDC, -10], [JUP, 40]]);
  assert.equal(parsed.feeSol, 0.00204428);
});
