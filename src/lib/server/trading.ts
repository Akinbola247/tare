import "server-only";
import { randomUUID } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";
import { getToken, jupiter } from "./market";
import { holdings, rpc, getChainTransaction, parseTransaction, valueEvent } from "./chain";
import { db, saveEvent } from "./db";
import { feeAccountOpen, tradingFee } from "./fees";
import { HttpError, invalidate } from "./http";
import { decode58, encode58, fromRaw, isAddress, toRaw } from "../format";
import { assembleSwap, feeFor, MAX_TRANSACTION_BYTES, TOKEN_ACCOUNT_RENT_SOL, type JupiterBuild, type TareFee } from "../swap";
import { SOL, USDC, type Quote } from "../types";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const quoteSchema = z.object({
  mint: z.string().refine(isAddress, "Invalid token address."),
  side: z.enum(["buy", "sell"]),
  amount: z.string().max(40),
  slippageBps: z.number().int().min(10).max(500).default(100),
  provider: z.enum(["jupiter", "vibed"]).default("jupiter"),
});

interface StoredQuote {
  quote: Quote;
  raw: any;
  request: z.infer<typeof quoteSchema>;
  fee: { wallet: string; bps: number } | null;
  feeAmount: bigint;
  opensFeeAccount: boolean;
}
const quotes = new Map<string, StoredQuote>();

export const tradingEnabled = () => process.env.ENABLE_MAINNET_TRADING === "true";

// Vibed's test system loses changes that overlap with any other request, even a read, so requests take turns.
// Kept globally because Next.js loads this file separately for background work and for requests.
const queue = (globalThis as unknown as { tareTestQueue?: { last: Promise<unknown>; waiting: number } }).tareTestQueue ??= { last: Promise.resolve(), waiting: 0 };
function inTurn<T>(send: () => Promise<T>): Promise<T> {
  if (queue.waiting >= 30) throw new HttpError(503, "Test cards are busy right now. Please try again in a minute.");
  queue.waiting++;
  const result = queue.last.then(send).finally(() => { queue.waiting--; });
  queue.last = result.catch(() => undefined);
  return result;
}

export async function vibed<T>(path: string, options: { method?: string; body?: unknown; terminal?: boolean; key?: string | null; idempotency?: string } = {}): Promise<T> {
  const key = options.terminal ? process.env.VIBED_TERMINAL_KEY : options.key;
  if (!key) throw new HttpError(503, options.terminal ? "Vibed trading is not configured yet." : "Virtual cards are not configured yet.");
  const { external } = await import("./http");
  const send = () => external<T>("https://vibed.cards/api/v1" + path, {
    method: options.method || (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.terminal ? { "x-vibed-key": key } : { Authorization: `Bearer ${key}` }),
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.idempotency ? { "Idempotency-Key": options.idempotency } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }, "Vibed");
  if (!key.startsWith("vbd_test_")) return send();
  return inTurn(send).catch(error => {
    if (error instanceof HttpError && error.message.includes("open cards")) {
      throw new HttpError(503, "There are no new test cards left right now. Sign out to try the card demo instead.");
    }
    throw error;
  });
}

// Vibed sets its minimum again when it builds the trade, usually within 0.05% of the quote. Showing a slightly
// lower minimum lets those trades through while still guaranteeing what the user was shown.
const VIBED_PRICE_ROOM_BPS = 50n;
const QUOTE_ONLY_WALLET = "11111111111111111111111111111112";

async function jupiterBuild(inputMint: string, outputMint: string, amount: bigint, slippageBps: number, taker: string, exclude: string[] = []) {
  const params = new URLSearchParams({
    inputMint, outputMint, amount: String(amount), slippageBps: String(slippageBps), taker,
    transactionVersion: "0",
    // Fixed routes use the same compute as the simulation, so the network fee stays predictable.
    dynamicSwap: "false",
    // Leave room for Tare's fee instructions.
    maxBytes: "1040",
    ...(exclude.length ? { excludeDexes: exclude.join(",") } : {}),
  });
  const build = await jupiter<JupiterBuild>("/swap/v2/build?" + params);
  if (!build?.outAmount || !build.otherAmountThreshold || !build.swapInstruction) {
    throw new HttpError(502, "No swap route is available for this amount.");
  }
  return build;
}

/** The route would fail or pay less than the minimum, but another one may work. */
class RouteError extends HttpError {
  constructor() { super(409, "The price changed. Get a new quote before signing."); }
}

const routeLabels = (build: JupiterBuild) => (build.routePlan ?? []).flatMap(r => r.swapInfo?.label ? [r.swapInfo.label] : []);

/**
 * Prepares the swap the user reviewed. If its route no longer works, tries others that still
 * guarantee at least the minimum shown in the quote.
 */
async function prepareReviewedSwap({ quote: q, raw, feeAmount }: StoredQuote, wallet: string, fee: TareFee | null) {
  const minimum = BigInt(q.minAmountOut) + (q.side === "sell" ? feeAmount : 0n);
  const swapAmount = BigInt((raw as JupiterBuild).inAmount);
  // A slightly tighter limit absorbs small price moves while keeping the minimum shown in the quote.
  const slippage = q.slippageBps - Math.min(25, Math.ceil(q.slippageBps / 2));
  const failed = new Set<string>();
  // A quote made before connecting was built for a different wallet, so it can't be used directly.
  let build: JupiterBuild | null = q.wallet === wallet ? raw : null;
  for (let attempt = 0; attempt < 4; attempt++) {
    build ??= await jupiterBuild(q.inputMint, q.outputMint, swapAmount, slippage, wallet, [...failed]).catch(error => {
      // Excluding the failed exchanges can leave no route at all.
      if (failed.size && error instanceof HttpError && error.status === 400) return null;
      throw error;
    });
    if (!build || BigInt(build.otherAmountThreshold) < minimum) break;
    try {
      return await prepareSwap({ build, wallet, side: q.side, fee });
    } catch (error) {
      if (!(error instanceof RouteError)) throw error;
      for (const label of routeLabels(build)) failed.add(label);
      build = null;
    }
  }
  throw new RouteError();
}

/** Runs the transaction without sending it, so a swap that would fail is caught before the user signs. */
async function simulate(transaction: string) {
  const { value } = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>("simulateTransaction", [transaction, {
    encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
  }]);
  if (!value.err) return value.unitsConsumed;
  const detail = JSON.stringify(value.err) + (value.logs ?? []).join(" ");
  if (/insufficient lamports|InsufficientFundsForRent|InsufficientFundsForFee|AccountNotFound/.test(detail)) {
    throw new HttpError(400, "Your wallet needs a little more SOL to cover network fees and token accounts.");
  }
  throw new RouteError();
}

/** Simulates the swap both to catch failures and to set an accurate compute limit. */
async function prepareSwap(input: { build: JupiterBuild; wallet: string; side: "buy" | "sell"; fee: TareFee | null }) {
  const latest = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const { blockhash, lastValidBlockHeight } = latest.value;
  const encode = (tx: VersionedTransaction) => {
    let bytes: Uint8Array;
    try { bytes = tx.serialize(); } catch { throw new HttpError(422, "This route is too large for one transaction. Try a different amount."); }
    if (bytes.length > MAX_TRANSACTION_BYTES) throw new HttpError(422, "This route is too large for one transaction. Try a different amount.");
    return Buffer.from(bytes).toString("base64");
  };
  const draft = encode(assembleSwap({ ...input, blockhash }));
  const unitsConsumed = await simulate(draft);
  return { transaction: encode(assembleSwap({ ...input, blockhash, unitsConsumed })), lastValidBlockHeight };
}

export async function createQuote(request: z.infer<typeof quoteSchema>, wallet: string | null): Promise<Quote> {
  if (request.mint === USDC) throw new HttpError(400, "Choose an asset other than USDC.");
  const token = await getToken(request.mint);
  let rawAmount: string;
  try { rawAmount = toRaw(request.amount, request.side === "buy" ? 6 : token.decimals); }
  catch (e) { throw new HttpError(400, (e as Error).message); }

  const inputMint = request.side === "buy" ? USDC : token.mint;
  const outputMint = request.side === "buy" ? token.mint : USDC;
  let raw: any;
  let outAmount: string, minAmountOut: string, route: string[];
  let priceImpact: number | null = null;
  let fee: ReturnType<typeof tradingFee> = null;
  let feeAmount = 0n;
  let opensFeeAccount = false;
  const slippageBps = request.provider === "vibed" ? 0 : request.slippageBps;

  if (request.provider === "vibed") {
    if (!wallet) throw new HttpError(401, "Connect your wallet to get a Vibed quote.");
    const usd = fromRaw(rawAmount, 6);
    if (request.side === "buy" && (usd < 1 || usd > 10000)) throw new HttpError(400, "Vibed purchases must be between $1 and $10,000.");
    const result = await vibed<any>("/terminal/quote", {
      terminal: true,
      body: vibedBody(request, rawAmount, wallet),
    });
    raw = result.quote;
    if (!raw?.amountOut || !raw?.minAmountOut) throw new HttpError(502, "Vibed returned an incomplete quote.");
    outAmount = String(raw.amountOut);
    minAmountOut = String(BigInt(raw.minAmountOut) * (10000n - VIBED_PRICE_ROOM_BPS) / 10000n);
    route = Array.isArray(raw.route) ? raw.route.map(String) : [];
  } else {
    fee = tradingFee();
    if (fee && fee.wallet === wallet) fee = null;
    const gross = BigInt(rawAmount);
    if (fee && request.side === "buy") feeAmount = feeFor(gross, fee.bps);
    // Routes don't depend on the wallet, so anyone can get a quote before connecting one.
    raw = await jupiterBuild(inputMint, outputMint, gross - feeAmount, request.slippageBps, wallet ?? QUOTE_ONLY_WALLET);
    if (fee && request.side === "sell") feeAmount = feeFor(BigInt(raw.outAmount), fee.bps);
    const saleFee = request.side === "sell" ? feeAmount : 0n;
    if (BigInt(raw.otherAmountThreshold) <= saleFee) throw new HttpError(400, "This amount is too small to trade.");
    outAmount = String(BigInt(raw.outAmount) - saleFee);
    minAmountOut = String(BigInt(raw.otherAmountThreshold) - saleFee);
    route = [...new Set<string>((raw.routePlan ?? []).map((r: any) => String(r.swapInfo?.label || "Unknown")))];
    priceImpact = raw.priceImpactPct != null && Number.isFinite(Number(raw.priceImpactPct)) ? Number(raw.priceImpactPct) * 100 : null;
    if (feeAmount > 0n) opensFeeAccount = !await feeAccountOpen(fee!.wallet);
  }

  const input = fromRaw(rawAmount, request.side === "buy" ? 6 : token.decimals);
  const output = fromRaw(outAmount, request.side === "buy" ? token.decimals : 6);
  const minimumOutput = fromRaw(minAmountOut, request.side === "buy" ? token.decimals : 6);
  if (token.price == null) throw new HttpError(422, "A current USD price is unavailable for this token.");
  const sol = token.mint === SOL ? token : await getToken(SOL);
  const quote: Quote = {
    id: randomUUID(),
    provider: request.provider,
    mint: token.mint,
    side: request.side,
    inputMint, outputMint,
    inAmount: rawAmount, outAmount, minAmountOut,
    input, output, minimumOutput,
    inputUsd: request.side === "buy" ? input : input * token.price,
    outputUsd: request.side === "sell" ? output : output * token.price,
    priceImpact,
    networkFeeUsd: sol.price == null ? null : sol.price * ((request.provider === "jupiter" ? 0.000105 : 0.000017) +
      (opensFeeAccount ? TOKEN_ACCOUNT_RENT_SOL : 0)),
    ...(fee && feeAmount > 0n ? { tareFeeUsd: fromRaw(String(feeAmount), 6), tareFeeBps: fee.bps } : {}),
    ...(request.provider === "vibed" && raw.feeOut != null ? { tareFeeUsd: fromRaw(String(raw.feeOut), 6) } : {}),
    ...(opensFeeAccount && sol.price != null ? { accountSetupUsd: sol.price * TOKEN_ACCOUNT_RENT_SOL } : {}),
    route, slippageBps,
    expiresAt: Date.now() + 30000,
    wallet,
  };
  for (const [id, stored] of quotes) if (stored.quote.expiresAt < Date.now()) quotes.delete(id);
  if (quotes.size > 5000) quotes.delete(quotes.keys().next().value!);
  quotes.set(quote.id, { quote, raw, request, fee, feeAmount, opensFeeAccount });
  return quote;
}

function vibedBody(request: z.infer<typeof quoteSchema>, amount: string, wallet: string) {
  return {
    wallet, mint: request.mint, side: request.side,
    ...(request.side === "buy" ? { usd: fromRaw(amount, 6) } : { amount }),
  };
}

interface OrderData {
  quote: Quote;
  transaction: string;
  fingerprint?: string;
  lastValidBlockHeight?: number;
}

export async function buildTrade(id: string, wallet: string) {
  if (!tradingEnabled()) throw new HttpError(403, "Mainnet trading is not enabled on this site.");
  const stored = quotes.get(id);
  if (!stored || stored.quote.expiresAt < Date.now()) throw new HttpError(409, "This quote expired. Get a new quote.");
  const q = stored.quote;
  if (q.wallet && q.wallet !== wallet) throw new HttpError(403, "This quote belongs to another wallet.");
  const balance = (await holdings(wallet)).holdings.find(h => h.mint === q.inputMint);
  if (!balance || BigInt(balance.raw) < BigInt(q.inAmount)) throw new HttpError(400, "Your wallet balance is too low for this trade.");

  let tx: string;
  let fingerprint: string | undefined;
  let lastValidBlockHeight: number | undefined;
  if (q.provider === "vibed") {
    const result = await vibed<any>("/terminal/build", { terminal: true, body: vibedBody(stored.request, q.inAmount, wallet) });
    tx = result.transaction;
    fingerprint = result.fingerprint;
    if (!tx || !fingerprint) throw new HttpError(502, "Vibed could not build this transaction.");
    const minimum = result.quote?.minAmountOut;
    if (!minimum) throw new HttpError(502, "Vibed could not build this transaction.");
    if (BigInt(minimum) < BigInt(q.minAmountOut)) {
      throw new HttpError(409, "The price changed. Get a new quote before signing.");
    }
  } else {
    const fee = stored.fee && stored.feeAmount > 0n && stored.fee.wallet !== wallet
      ? { wallet: stored.fee.wallet, amount: stored.feeAmount, openAccount: stored.opensFeeAccount } : null;
    const prepared = await prepareReviewedSwap(stored, wallet, fee);
    tx = prepared.transaction;
    lastValidBlockHeight = prepared.lastValidBlockHeight;
  }
  const decoded = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
  if (decoded.message.staticAccountKeys[0]?.toBase58() !== wallet) {
    throw new HttpError(502, "The transaction has an unexpected fee payer.");
  }
  // Jupiter swaps were already simulated while they were being prepared.
  if (q.provider === "vibed") await simulate(tx);
  const order: OrderData = { quote: q, transaction: tx, fingerprint, lastValidBlockHeight };
  db().prepare("INSERT INTO orders(id,wallet,data,status,created) VALUES(?,?,?,?,?)")
    .run(q.id, wallet, JSON.stringify(order), "built", Date.now());
  quotes.delete(id);
  return { id: q.id, transaction: tx };
}

export async function submitTrade(id: string, signed: string, wallet: string) {
  if (!tradingEnabled()) throw new HttpError(403, "Mainnet trading is not enabled on this site.");
  const row = db().prepare("SELECT * FROM orders WHERE id=? AND wallet=?").get(id, wallet) as
    { data: string; status: string; created: number; signature: string | null } | undefined;
  if (!row) throw new HttpError(404, "Trade not found.");
  if (row.status !== "built") throw new HttpError(409, "This trade has already been submitted.");
  if (Date.now() - row.created > 120000) throw new HttpError(409, "This transaction expired. Get a new quote.");
  const order: OrderData = JSON.parse(row.data);
  let signature: string;
  try {
    const original = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
    const tx = VersionedTransaction.deserialize(Buffer.from(signed, "base64"));
    if (!Buffer.from(original.message.serialize()).equals(Buffer.from(tx.message.serialize()))) {
      throw new HttpError(400, "The signed transaction differs from the reviewed transaction.");
    }
    if (tx.signatures[0].every(b => b === 0)) throw new HttpError(400, "The transaction is not signed.");
    signature = encode58(tx.signatures[0]);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "Invalid signed transaction.");
  }

  const claimed = db().prepare("UPDATE orders SET status='submitting',signature=? WHERE id=? AND status='built'").run(signature, id);
  if (!claimed.changes) throw new HttpError(409, "This trade has already been submitted.");
  try {
    if (order.quote.provider === "vibed") {
      await vibed("/terminal/submit", {
        terminal: true,
        body: { wallet, mint: order.quote.mint, signed_transaction: signed, fingerprint: order.fingerprint },
      });
    } else {
      await rpc<string>("sendTransaction", [signed, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }]);
    }
    db().prepare("UPDATE orders SET status='submitted' WHERE id=?").run(id);
  } catch (error) {
    // The transaction may have reached the network even if the response failed.
    db().prepare("UPDATE orders SET status='unknown' WHERE id=?").run(id);
    return { id, signature, status: "unknown", error: error instanceof Error ? error.message : "Submission could not be confirmed." };
  }
  return { id, signature, status: "submitted" };
}

export async function tradeStatus(id: string, wallet: string) {
  const row = db().prepare("SELECT * FROM orders WHERE id=? AND wallet=?").get(id, wallet) as
    { data: string; status: string; signature: string | null; created: number } | undefined;
  if (!row) throw new HttpError(404, "Trade not found.");
  if (!row.signature) return { status: row.status, signature: null };
  if (row.status === "confirmed" || row.status === "failed") return { status: row.status, signature: row.signature };
  const tx = await getChainTransaction(row.signature);
  if (tx) {
    const order: OrderData = JSON.parse(row.data);
    const event = await valueEvent(parseTransaction(tx, wallet));
    // Value the actual settled stablecoin leg; otherwise use the reviewed quote.
    if (event.kind === "swap" && event.valueUsd == null) {
      event.valueUsd = order.quote.side === "buy" ? order.quote.inputUsd : order.quote.outputUsd;
      event.valueSource = "execution";
    }
    saveEvent(wallet, event);
    invalidate("holdings:" + wallet);
    const status = tx.meta.err ? "failed" : "confirmed";
    db().prepare("UPDATE orders SET status=? WHERE id=?").run(status, id);
    return { status, signature: row.signature };
  }
  const order: OrderData = JSON.parse(row.data);
  const age = Date.now() - row.created;
  if (age > 120000) {
    let expired = false;
    if (order.lastValidBlockHeight) {
      const height = await rpc<number>("getBlockHeight", [{ commitment: "finalized" }]);
      expired = height > order.lastValidBlockHeight;
    } else {
      // Solana blockhashes expire well before ten minutes.
      expired = age > 10 * 60000;
    }
    if (expired) {
      const statuses = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(
        "getSignatureStatuses", [[row.signature], { searchTransactionHistory: true }]);
      const found = statuses.value[0];
      if (!found) {
        db().prepare("UPDATE orders SET status='failed' WHERE id=?").run(id);
        return { status: "failed", signature: row.signature };
      }
      if (found.err && (found.confirmationStatus === "confirmed" || found.confirmationStatus === "finalized")) {
        db().prepare("UPDATE orders SET status='failed' WHERE id=?").run(id);
        return { status: "failed", signature: row.signature };
      }
    }
  }
  return { status: row.status, signature: row.signature };
}

export function validSignature(signature: string) {
  try { return decode58(signature).length === 64; } catch { return false; }
}
