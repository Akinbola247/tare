/**
 * Simulates live mainnet swaps, including Tare's fee, without signing or sending anything.
 * Usage: FEE_WALLET=<address> npm run check:mainnet
 */
import { PublicKey } from "@solana/web3.js";
import { assembleSwap, associatedAccount, feeFor, MAX_TRANSACTION_BYTES, type JupiterBuild } from "../src/lib/swap";
import { SOL, USDC } from "../src/lib/types";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
// A public wallet that holds enough SOL, USDC, and JUP to simulate trades. It never signs anything.
const holder = process.env.CHECK_WALLET || "FDYyAvtqbwUsCweJTQ2L2fUfmG6utbXUiedBPBKBywcL";
const feeWallet = process.env.FEE_WALLET;
const bps = Number(process.env.FEE_BPS || 50);
const rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
if (!feeWallet) throw new Error("Set FEE_WALLET to the wallet that receives Tare's fees.");

/* eslint-disable @typescript-eslint/no-explicit-any */
async function rpc(method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(rpcUrl, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => ({ error: { message: `HTTP ${response.status}` } }));
    if (!data.error) return data.result;
    if (attempt >= 3) throw new Error(`${method}: ${data.error.message}`);
    await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
  }
}

const key = process.env.JUPITER_API_KEY;
async function build(inputMint: string, outputMint: string, amount: bigint): Promise<JupiterBuild> {
  const params = new URLSearchParams({
    inputMint, outputMint, amount: String(amount), taker: holder, slippageBps: "100",
    transactionVersion: "0", dynamicSwap: "false", maxBytes: "1040",
  });
  const response = await fetch(`https://${key ? "api" : "lite-api"}.jup.ag/swap/v2/build?${params}`, { headers: key ? { "x-api-key": key } : {} });
  if (!response.ok) throw new Error(`Jupiter returned ${response.status}: ${await response.text()}`);
  return await response.json() as JupiterBuild;
}

const feeAccount = associatedAccount(new PublicKey(feeWallet), new PublicKey(USDC)).toBase58();
const tokenAmount = (data?: string) => data ? Buffer.from(data, "base64").readBigUInt64LE(64) : 0n;

async function main() {
  const before = await rpc("getAccountInfo", [feeAccount, { encoding: "base64" }]);
  const open = before.value != null, start = tokenAmount(before.value?.data[0]);
  console.log(`Fee wallet USDC account ${feeAccount}: ${open ? "open" : "not open yet; the first trade opens it"}`);
  let failed = false;
  for (const [name, side, mint, amount] of [
    ["Buy SOL with 10 USDC", "buy", SOL, 10_000_000n], ["Sell 0.1 SOL", "sell", SOL, 100_000_000n],
    ["Buy JUP with 25 USDC", "buy", JUP, 25_000_000n], ["Sell 5 JUP", "sell", JUP, 5_000_000n],
  ] as const) {
    try {
      const buyFee = side === "buy" ? feeFor(amount, bps) : 0n;
      const b = side === "buy" ? await build(USDC, mint, amount - buyFee) : await build(mint, USDC, amount);
      const fee = side === "buy" ? buyFee : feeFor(BigInt(b.outAmount), bps);
      const { value: { blockhash } } = await rpc("getLatestBlockhash", []);
      const input = { build: b, wallet: holder, side, fee: { wallet: feeWallet!, amount: fee, openAccount: !open }, blockhash };
      const run = async (unitsConsumed?: number) => {
        const bytes = assembleSwap({ ...input, unitsConsumed }).serialize();
        const { value } = await rpc("simulateTransaction", [Buffer.from(bytes).toString("base64"), {
          encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [feeAccount] },
        }]);
        if (value.err) throw new Error(`${JSON.stringify(value.err)}\n${(value.logs ?? []).slice(-6).join("\n")}`);
        return { size: bytes.length, value };
      };
      // Same two steps as a real trade: measure compute, then use that limit.
      const first = await run();
      const { size, value } = await run(first.value.unitsConsumed);
      const received = tokenAmount(value.accounts[0]?.data[0]) - start;
      if (received !== fee) throw new Error(`Expected a fee of ${fee}, but the fee wallet received ${received}.`);
      if (size > MAX_TRANSACTION_BYTES) throw new Error(`Transaction is ${size} bytes.`);
      console.log(`PASS ${name}: fee ${Number(fee) / 1e6} USDC, ${value.unitsConsumed} compute units, ${size} bytes`);
    } catch (error) {
      failed = true;
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (failed) process.exitCode = 1;
}
void main();
