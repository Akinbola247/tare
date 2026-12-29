import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { buildTrade, createQuote, submitTrade } from "../../src/lib/server/trading";
import { SOL, USDC } from "../../src/lib/types";

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tare-terminal-")), "test.sqlite");
process.env.ENABLE_MAINNET_TRADING = "true";
process.env.VIBED_TERMINAL_KEY = "pk_term_a";
process.env.SOLANA_RPC_URL = "http://rpc.test";

const owner = Keypair.generate();
const wallet = owner.publicKey.toBase58();
const transaction = () => Buffer.from(new VersionedTransaction(new TransactionMessage({
  payerKey: owner.publicKey, recentBlockhash: SOL,
  instructions: [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: owner.publicKey, lamports: 1 })],
}).compileToV0Message()).serialize()).toString("base64");

let buildQuote: Record<string, string> = {}, simulationError: unknown = null, submitted: Record<string, unknown> | null = null;

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.includes("/api/v1/terminal/")) {
    assert.equal(new Headers(init?.headers).get("x-vibed-key"), "pk_term_a");
    if (url.endsWith("/quote")) {
      assert.deepEqual(body, { wallet, mint: SOL, side: "buy", usd: 25 });
      return Response.json({ quote: { amountOut: "400000000", minAmountOut: "396000000", feeOut: "125000", route: ["Raydium"] } });
    }
    if (url.endsWith("/build")) return Response.json({ transaction: transaction(), fingerprint: "print", quote: buildQuote });
    submitted = body;
    return Response.json({ signature: "sig", recorded: true });
  }
  if (body.method) {
    const usdc = { account: { data: { parsed: { info: { mint: USDC, tokenAmount: { amount: "50000000", decimals: 6 } } } } } };
    const value = body.method === "getBalance" ? 1e9 : body.method === "getTokenAccountsByOwner" ? [usdc]
      : { err: simulationError, logs: [], unitsConsumed: 1 };
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { value } });
  }
  // Token metadata and prices.
  return Response.json([
    { id: SOL, name: "Solana", symbol: "SOL", decimals: 9, usdPrice: 60 },
    { id: USDC, name: "USD Coin", symbol: "USDC", decimals: 6, usdPrice: 1 },
  ]);
}) as typeof fetch;

const quote = () => createQuote({ mint: SOL, side: "buy", amount: "25", slippageBps: 100, provider: "vibed" }, wallet);

test("a Vibed trade is quoted with its fee, checked, signed, and submitted", async () => {
  const q = await quote();
  assert.equal(q.output, 0.4);
  assert.equal(q.tareFeeUsd, 0.125);
  assert.deepEqual(q.route, ["Raydium"]);
  // The price slipped a little while the user was reading, but not below the minimum they saw.
  assert.equal(q.minAmountOut, "394020000");
  buildQuote = { amountOut: "399000000", minAmountOut: "395000000" };
  const built = await buildTrade(q.id, wallet);
  const signed = VersionedTransaction.deserialize(Buffer.from(built.transaction, "base64"));
  signed.sign([owner]);
  const result = await submitTrade(built.id, Buffer.from(signed.serialize()).toString("base64"), wallet);
  assert.equal(result.status, "submitted");
  assert.equal(submitted?.fingerprint, "print");
  assert.equal(submitted?.mint, SOL);
});

test("a Vibed trade that got worse or would fail never reaches the wallet", async () => {
  buildQuote = { amountOut: "398000000", minAmountOut: "394019999" };
  await assert.rejects(buildTrade((await quote()).id, wallet), /price changed/);
  buildQuote = { amountOut: "400000000" };
  await assert.rejects(buildTrade((await quote()).id, wallet), /could not build/);
  buildQuote = { amountOut: "400000000", minAmountOut: "396000000" };
  simulationError = { InstructionError: [0, { Custom: 1 }] };
  await assert.rejects(buildTrade((await quote()).id, wallet), /price changed/);
});
