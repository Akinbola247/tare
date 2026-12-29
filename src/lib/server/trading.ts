import "server-only";
import { randomUUID } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";
import { getToken, jupiter } from "./market";
import { holdings, rpc, getChainTransaction, parseTransaction, valueEvent } from "./chain";
import { db, saveEvent } from "./db";
import { HttpError, invalidate } from "./http";
import { decode58, encode58, fromRaw, isAddress, toRaw } from "../format";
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
}
const quotes = new Map<string, StoredQuote>();

export const tradingEnabled = () => process.env.ENABLE_MAINNET_TRADING === "true";

export async function vibed<T>(path: string, options: { method?: string; body?: unknown; terminal?: boolean; idempotency?: string } = {}): Promise<T> {
  const key = options.terminal ? process.env.VIBED_TERMINAL_KEY : process.env.VIBED_API_KEY;
  if (!key) throw new HttpError(503, options.terminal ? "Vibed trading is not configured yet." : "Virtual cards are not configured yet.");
  const { external } = await import("./http");
  return external<T>("https://vibed.cards/api/v1" + path, {
    method: options.method || (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.terminal ? { "x-vibed-key": key } : { Authorization: `Bearer ${key}` }),
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.idempotency ? { "Idempotency-Key": options.idempotency } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }, "Vibed");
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
    minAmountOut = String(raw.minAmountOut);
    route = Array.isArray(raw.route) ? raw.route.map(String) : [];
  } else {
    const params = new URLSearchParams({
      inputMint, outputMint, amount: rawAmount, slippageBps: String(request.slippageBps),
      restrictIntermediateTokens: "true",
    });
    raw = await jupiter<any>("/swap/v1/quote?" + params);
    if (!raw?.outAmount || !raw?.otherAmountThreshold) throw new HttpError(502, "No swap route is available for this amount.");
    outAmount = String(raw.outAmount);
    minAmountOut = String(raw.otherAmountThreshold);
    route = [...new Set<string>((raw.routePlan ?? []).map((r: any) => String(r.swapInfo?.label || "Unknown")))];
    priceImpact = raw.priceImpactPct != null && Number.isFinite(Number(raw.priceImpactPct)) ? Number(raw.priceImpactPct) * 100 : null;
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
    networkFeeUsd: sol.price == null ? null : sol.price * (request.provider === "jupiter" ? 0.000105 : 0.000005),
    route, slippageBps,
    expiresAt: Date.now() + 30000,
    wallet,
  };
  for (const [id, stored] of quotes) if (stored.quote.expiresAt < Date.now()) quotes.delete(id);
  if (quotes.size > 5000) quotes.delete(quotes.keys().next().value!);
  quotes.set(quote.id, { quote, raw, request });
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
  if (!tradingEnabled()) throw new HttpError(403, "Mainnet trading is disabled in this staging environment.");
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
    if (!minimum || BigInt(minimum) < BigInt(q.minAmountOut)) {
      throw new HttpError(409, "The price changed. Get a new quote before signing.");
    }
  } else {
    const result = await jupiter<any>("/swap/v1/swap", {
      method: "POST",
      body: JSON.stringify({
        quoteResponse: stored.raw,
        userPublicKey: wallet,
        dynamicComputeUnitLimit: true,
        wrapAndUnwrapSol: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 100000, priorityLevel: "medium" } },
      }),
    });
    tx = result.swapTransaction;
    lastValidBlockHeight = result.lastValidBlockHeight;
    if (!tx) throw new HttpError(502, "Jupiter could not build this transaction.");
  }
  const decoded = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
  if (decoded.message.staticAccountKeys[0]?.toBase58() !== wallet) {
    throw new HttpError(502, "The transaction has an unexpected fee payer.");
  }
  const order: OrderData = { quote: q, transaction: tx, fingerprint, lastValidBlockHeight };
  db().prepare("INSERT INTO orders(id,wallet,data,status,created) VALUES(?,?,?,?,?)")
    .run(q.id, wallet, JSON.stringify(order), "built", Date.now());
  quotes.delete(id);
  return { id: q.id, transaction: tx };
}

export async function submitTrade(id: string, signed: string, wallet: string) {
  if (!tradingEnabled()) throw new HttpError(403, "Mainnet trading is disabled in this staging environment.");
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
      await rpc<string>("sendTransaction", [signed, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }]);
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
