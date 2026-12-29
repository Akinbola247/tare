import "server-only";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { z } from "zod";
import { db, getEvents, saveEvent, transaction } from "./db";
import { getChainTransaction, parseTransaction, rpc } from "./chain";
import { cached, HttpError, invalidate } from "./http";
import { getToken, getTokens } from "./market";
import { encode58, fromRaw, isAddress, toRaw } from "../format";
import { SOL, TOKEN_2022, TOKEN_PROGRAM, USDC, type ChainEvent, type Holding, type Quote, type Token } from "../types";

/* eslint-disable @typescript-eslint/no-explicit-any */
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PROGRAM = new PublicKey(TOKEN_PROGRAM);
const ASSOCIATED = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const DECIMALS = 6;

export interface DevnetMint {
  reference: string;
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  decimals: number;
}

interface DevnetOrder {
  kind: "trade" | "claim" | "reserve";
  transaction: string;
  lastValidBlockHeight: number;
  quote?: Quote;
  solPrice: number | null;
  destination?: string;
  asset?: string;
  amount?: string;
}

interface OrderRow {
  id: string;
  wallet: string;
  data: string;
  status: string;
  created: number;
  signature: string | null;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export const devnetQuoteSchema = z.object({
  mint: z.string().refine(isAddress, "Invalid token address."),
  side: z.enum(["buy", "sell"]),
  amount: z.string().max(40),
  slippageBps: z.number().int().min(10).max(500).default(100),
  scenario: z.union([z.literal(0), z.literal(20), z.literal(-20)]).default(0),
});

const quotes = new Map<string, { quote: Quote; reference: string; scenario: number; solPrice: number | null }>();

export function treasury(): Keypair {
  const configured = process.env.DEVNET_TREASURY_KEY;
  if (configured) return Keypair.fromSecretKey(Uint8Array.from(Buffer.from(configured, "base64")));
  const database = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "tare.sqlite");
  const file = path.join(path.dirname(database), "devnet-treasury.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    const key = Keypair.generate();
    try {
      fs.writeFileSync(file, JSON.stringify(Array.from(key.secretKey)), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

export async function devnetRpc<T>(method: string, params: unknown[]): Promise<T> {
  return rpc<T>(method, params, "devnet");
}

async function ensureDevnet() {
  await cached("devnet-genesis", 3600000, async () => {
    const genesis = await devnetRpc<string>("getGenesisHash", []);
    if (genesis !== DEVNET_GENESIS) throw new HttpError(503, "The configured test network is not Solana devnet.");
    return true;
  });
}

export function associated(owner: PublicKey, mint: PublicKey) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), PROGRAM.toBuffer(), mint.toBuffer()], ASSOCIATED)[0];
}

export function createAta(payer: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: ASSOCIATED,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associated(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

function amountData(code: number, amount: bigint, checked = false) {
  const data = Buffer.alloc(checked ? 10 : 9);
  data[0] = code;
  data.writeBigUInt64LE(amount, 1);
  if (checked) data[9] = DECIMALS;
  return data;
}

function mintTo(mint: PublicKey, owner: PublicKey, amount: bigint) {
  const authority = treasury().publicKey;
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: associated(owner, mint), isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: amountData(7, amount),
  });
}

function burn(mint: PublicKey, owner: PublicKey, amount: bigint) {
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: associated(owner, mint), isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: amountData(8, amount),
  });
}

async function balance(address: string) {
  return (await devnetRpc<{ value: number }>("getBalance", [address, { commitment: "confirmed" }])).value;
}

async function tokenBalance(owner: PublicKey, mint: PublicKey): Promise<bigint> {
  const result = await devnetRpc<{ value: any }>("getAccountInfo", [
    associated(owner, mint).toBase58(), { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  return BigInt(result.value?.data?.parsed?.info?.tokenAmount?.amount ?? "0");
}

let lastRefill = 0;
async function refillTreasury() {
  if (Date.now() - lastRefill < 60 * 60 * 1000) return;
  lastRefill = Date.now();
  try {
    const address = treasury().publicKey.toBase58();
    const response = await fetch("https://0tx.io/drip/v1/sol", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ devnet_address: address }),
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    if (response.ok) {
      const data = await response.json();
      if (data.network === "devnet" && data.devnet_address === address) await sleep(1500);
    }
  } catch { /* The user can still pay with their own devnet SOL. */ }
}

async function feePayer(user?: string): Promise<PublicKey> {
  const key = treasury().publicKey;
  let funds = await balance(key.toBase58());
  if (funds < 4_000_000) {
    await refillTreasury();
    funds = await balance(key.toBase58());
  }
  if (funds >= 4_000_000) return key;
  if (user && await balance(user) >= 4_000_000) return new PublicKey(user);
  throw new HttpError(503, "Devnet test funding is temporarily unavailable. Add devnet SOL from https://faucet.solana.com and try again.");
}

async function latest() {
  return (await devnetRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    "getLatestBlockhash", [{ commitment: "confirmed" }])).value;
}

async function compile(payer: PublicKey, instructions: TransactionInstruction[]) {
  const block = await latest();
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: block.blockhash, instructions }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  const key = treasury();
  const signers = message.staticAccountKeys.slice(0, message.header.numRequiredSignatures);
  if (signers.some(s => s.equals(key.publicKey))) tx.sign([key]);
  return { tx, lastValidBlockHeight: block.lastValidBlockHeight };
}

function encoded(tx: VersionedTransaction) {
  return Buffer.from(tx.serialize()).toString("base64");
}

async function waitFor(signature: string, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    const tx = await getChainTransaction(signature, "devnet");
    if (tx) return tx;
    await sleep(1000);
  }
  return null;
}

export function devnetMints(): DevnetMint[] {
  return (db().prepare("SELECT data FROM devnet_mints").all() as { data: string }[]).map(r => JSON.parse(r.data));
}

export function findDevnetMint(mint: string): DevnetMint | undefined {
  const row = db().prepare("SELECT data FROM devnet_mints WHERE mint=? OR reference=?").get(mint, mint) as { data: string } | undefined;
  return row ? JSON.parse(row.data) : undefined;
}

const mintLocks = new Map<string, Promise<DevnetMint>>();

async function ensureMint(reference: string, token?: Token, user?: string): Promise<DevnetMint> {
  const running = mintLocks.get(reference);
  if (running) return running;
  const job = (async () => {
    await ensureDevnet();
    const existing = findDevnetMint(reference);
    if (existing) {
      const account = await devnetRpc<{ value: any }>("getAccountInfo", [existing.mint, { encoding: "base64", commitment: "confirmed" }]);
      if (account.value) return existing;
    }
    const cash = reference === USDC;
    const source = cash ? null : token ?? await getToken(reference);
    const mint = Keypair.generate();
    const authority = treasury();
    const payer = await feePayer(user);
    const rent = await cached("devnet-mint-rent", 3600000, () => devnetRpc<number>("getMinimumBalanceForRentExemption", [82]));
    const init = Buffer.alloc(67);
    init[0] = 20; // InitializeMint2
    init[1] = DECIMALS;
    authority.publicKey.toBuffer().copy(init, 2);
    init[34] = 0; // No freeze authority

    const record: DevnetMint = {
      reference,
      mint: mint.publicKey.toBase58(),
      symbol: cash ? "tUSD" : `t${source!.symbol}`,
      name: cash ? "Tare test dollars" : `${source!.name} (devnet)`,
      icon: cash ? null : source!.icon,
      decimals: DECIMALS,
    };
    const { tx } = await compile(payer, [
      SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: mint.publicKey, lamports: rent, space: 82, programId: PROGRAM }),
      new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: init }),
    ]);
    if (!payer.equals(authority.publicKey)) throw new HttpError(503, "Tare's devnet funding is temporarily unavailable. Please try again later.");
    tx.sign([mint]);
    const signature = encode58(tx.signatures[0]);
    await devnetRpc("sendTransaction", [encoded(tx), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
    const confirmed = await waitFor(signature);
    if (!confirmed) throw new HttpError(504, "Creating the devnet token is taking longer than expected. Please try again.");
    if (confirmed.meta.err) throw new HttpError(502, "Could not create the devnet token.");
    db().prepare("INSERT INTO devnet_mints(reference,mint,data) VALUES(?,?,?) ON CONFLICT(reference) DO UPDATE SET mint=excluded.mint,data=excluded.data")
      .run(reference, record.mint, JSON.stringify(record));
    return record;
  })();
  mintLocks.set(reference, job);
  try { return await job; }
  finally { mintLocks.delete(reference); }
}

function tokenFromMint(m: DevnetMint, source?: Token | null): Token {
  const cash = m.reference === USDC;
  return {
    mint: m.mint,
    name: m.name,
    symbol: m.symbol,
    icon: source?.icon ?? m.icon,
    decimals: m.decimals,
    price: cash ? 1 : source?.price ?? null,
    change: cash ? 0 : source?.change ?? null,
    liquidity: null,
    volume: null,
    marketCap: null,
    holders: null,
    verified: true,
    tags: source?.tags ?? [],
    organicScore: null,
    mintAuthorityDisabled: false,
    freezeAuthorityDisabled: true,
    topHoldersPercentage: null,
    referenceMint: m.reference,
    devnetMint: m.mint,
  };
}

export async function devnetToken(mint: string): Promise<Token> {
  const known = findDevnetMint(mint);
  if (known?.reference === USDC) return { ...tokenFromMint(known), mint };
  const reference = known?.reference ?? mint;
  if (reference === USDC) {
    const source = await getToken(USDC);
    return { ...source, mint, symbol: "tUSD", name: "Tare test dollars", decimals: DECIMALS, price: 1, referenceMint: USDC, devnetMint: null };
  }
  const source = await getToken(reference);
  return {
    ...source,
    mint,
    symbol: `t${source.symbol}`,
    name: `${source.name} (devnet)`,
    decimals: DECIMALS,
    referenceMint: reference,
    devnetMint: known?.mint ?? null,
  };
}

export async function devnetTokens(mints: string[]): Promise<Token[]> {
  const known = mints.map(m => findDevnetMint(m)).filter((m): m is DevnetMint => Boolean(m));
  const references = [...new Set(known.map(m => m.reference).filter(m => m !== USDC))];
  const sources = references.length ? await getTokens(references).catch(() => [] as Token[]) : [];
  const map = new Map(sources.map(t => [t.mint, t]));
  return known.map(m => tokenFromMint(m, map.get(m.reference)));
}

export function devnetCashMint() {
  return findDevnetMint(USDC)?.mint ?? null;
}

export async function devnetHoldings(wallet: string) {
  return cached("devnet-holdings:" + wallet, 5000, async () => {
    const [sol, standard, extended] = await Promise.all([
      devnetRpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }]),
      devnetRpc<{ value: any[] }>("getTokenAccountsByOwner", [wallet, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
      devnetRpc<{ value: any[] }>("getTokenAccountsByOwner", [wallet, { programId: TOKEN_2022 }, { encoding: "jsonParsed", commitment: "confirmed" }]),
    ]);
    const map = new Map<string, { raw: bigint; decimals: number }>();
    map.set(SOL, { raw: BigInt(sol.value), decimals: 9 });
    for (const account of [...standard.value, ...extended.value]) {
      const info = account.account.data.parsed.info;
      const raw = BigInt(info.tokenAmount.amount);
      if (!raw) continue;
      const old = map.get(info.mint);
      map.set(info.mint, { raw: raw + (old?.raw ?? 0n), decimals: info.tokenAmount.decimals });
    }
    const tokens = await devnetTokens([...map.keys()]);
    const solToken = await getToken(SOL).catch(() => null);
    const metadata = new Map(tokens.map(t => [t.mint, t]));
    if (solToken) metadata.set(SOL, { ...solToken, name: "Solana (devnet)" });
    const list: Holding[] = [...map].map(([mint, b]) => {
      const token = metadata.get(mint) ?? null;
      const amount = fromRaw(b.raw, b.decimals);
      return { mint, raw: b.raw.toString(), amount, decimals: b.decimals, token, value: token?.price != null ? amount * token.price : null };
    });
    list.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    return { wallet, holdings: list, warnings: [] as string[], updatedAt: Date.now() };
  });
}

export async function devnetActivity(wallet: string) {
  const list = await devnetRpc<{ signature: string; blockTime: number | null; err: unknown }[]>(
    "getSignaturesForAddress", [wallet, { limit: 15, commitment: "confirmed" }]);
  return list.map(s => ({ signature: s.signature, time: s.blockTime, failed: Boolean(s.err) }));
}

function ratio(value: number): [bigint, bigint] {
  if (!Number.isFinite(value) || value <= 0) throw new HttpError(422, "A current USD price is unavailable for this token.");
  const [whole, fraction = ""] = value.toFixed(30).split(".");
  return [BigInt(whole + fraction), 10n ** BigInt(fraction.length)];
}

function outputFor(side: "buy" | "sell", input: bigint, price: number) {
  const [n, d] = ratio(price);
  return side === "buy" ? input * d / n : input * n / d;
}

export async function devnetQuote(input: z.infer<typeof devnetQuoteSchema>, wallet: string | null): Promise<Quote> {
  const token = await devnetToken(input.mint);
  const reference = token.referenceMint!;
  if (reference === USDC) throw new HttpError(400, "Choose an asset other than test dollars.");
  if (token.price == null || token.price <= 0) throw new HttpError(422, "A current USD price is unavailable for this token.");
  let raw: bigint;
  try { raw = BigInt(toRaw(input.amount, DECIMALS)); }
  catch (e) { throw new HttpError(400, (e as Error).message); }

  const price = token.price * (1 + input.scenario / 100);
  const out = outputFor(input.side, raw, price);
  if (out <= 0n) throw new HttpError(400, "This amount is too small to trade.");
  if (out > 18446744073709551615n) throw new HttpError(400, "This amount is too large to trade.");
  const minimum = out * BigInt(10000 - input.slippageBps) / 10000n;
  const sol = reference === SOL ? token : await getToken(SOL).catch(() => null);
  const cash = devnetCashMint() ?? USDC;
  const asset = token.devnetMint ?? reference;
  const inputAmount = fromRaw(raw, DECIMALS), outputAmount = fromRaw(out, DECIMALS);
  const quote: Quote = {
    id: randomUUID(),
    provider: "devnet",
    mint: input.mint,
    side: input.side,
    inputMint: input.side === "buy" ? cash : asset,
    outputMint: input.side === "buy" ? asset : cash,
    inAmount: raw.toString(),
    outAmount: out.toString(),
    minAmountOut: minimum.toString(),
    input: inputAmount,
    output: outputAmount,
    minimumOutput: fromRaw(minimum, DECIMALS),
    inputUsd: input.side === "buy" ? inputAmount : outputAmount,
    outputUsd: input.side === "buy" ? inputAmount : outputAmount,
    priceImpact: null,
    networkFeeUsd: 0,
    route: [input.scenario ? `Tare devnet (${input.scenario > 0 ? "+" : ""}${input.scenario}% test price)` : "Tare devnet"],
    slippageBps: input.slippageBps,
    expiresAt: Date.now() + 60000,
    wallet,
  };
  for (const [id, stored] of quotes) if (stored.quote.expiresAt < Date.now()) quotes.delete(id);
  if (quotes.size > 5000) quotes.delete(quotes.keys().next().value!);
  quotes.set(quote.id, { quote, reference, scenario: input.scenario, solPrice: sol?.price ?? null });
  return quote;
}

function saveOrder(id: string, wallet: string, order: DevnetOrder) {
  db().prepare("INSERT INTO devnet_orders(id,wallet,data,status,created) VALUES(?,?,?,'built',?)")
    .run(id, wallet, JSON.stringify(order), Date.now());
}

function getOrder(id: string, wallet: string): OrderRow {
  const row = db().prepare("SELECT * FROM devnet_orders WHERE id=? AND wallet=?").get(id, wallet) as OrderRow | undefined;
  if (!row) throw new HttpError(404, "Devnet transaction not found.");
  return row;
}

export async function buildDevnetTrade(id: string, wallet: string) {
  await ensureDevnet();
  const stored = quotes.get(id);
  if (!stored || stored.quote.expiresAt < Date.now()) throw new HttpError(409, "This quote expired. Get a new quote.");
  const q = stored.quote;
  if (q.wallet && q.wallet !== wallet) throw new HttpError(403, "This quote belongs to another wallet.");
  await reconcileDevnet(wallet);
  const pending = db().prepare("SELECT id FROM devnet_orders WHERE wallet=? AND status IN ('submitting','submitted','unknown') LIMIT 1").get(wallet);
  if (pending) throw new HttpError(409, "A previous devnet transaction is still pending. Check its status before trading again.");

  const token = await getToken(stored.reference);
  if (token.price == null) throw new HttpError(422, "A current USD price is unavailable for this token.");
  const current = outputFor(q.side, BigInt(q.inAmount), token.price * (1 + stored.scenario / 100));
  if (current < BigInt(q.minAmountOut)) throw new HttpError(409, "The price changed. Get a new quote before signing.");

  const cash = await ensureMint(USDC, undefined, wallet);
  const asset = await ensureMint(stored.reference, token, wallet);
  const owner = new PublicKey(wallet);
  const cashMint = new PublicKey(cash.mint), assetMint = new PublicKey(asset.mint);
  const inputMint = q.side === "buy" ? cashMint : assetMint;
  const outputMint = q.side === "buy" ? assetMint : cashMint;
  const available = await tokenBalance(owner, inputMint);
  if (available < BigInt(q.inAmount)) throw new HttpError(400, "Your devnet balance is too low for this trade.");

  const payer = await feePayer(wallet);
  const { tx, lastValidBlockHeight } = await compile(payer, [
    createAta(payer, owner, outputMint),
    burn(inputMint, owner, BigInt(q.inAmount)),
    mintTo(outputMint, owner, BigInt(q.outAmount)),
  ]);
  const quote: Quote = {
    ...q,
    wallet,
    inputMint: inputMint.toBase58(),
    outputMint: outputMint.toBase58(),
  };
  saveOrder(id, wallet, { kind: "trade", transaction: encoded(tx), lastValidBlockHeight, quote, solPrice: stored.solPrice });
  quotes.delete(id);
  return { id, transaction: encoded(tx) };
}

function verifySigned(tx: VersionedTransaction) {
  const message = Buffer.from(tx.message.serialize());
  const count = tx.message.header.numRequiredSignatures;
  for (let i = 0; i < count; i++) {
    const signature = tx.signatures[i];
    if (!signature) return false;
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(tx.message.staticAccountKeys[i].toBytes()).toString("base64url") },
      format: "jwk",
    });
    if (!verify(null, message, key, Buffer.from(signature))) return false;
  }
  return true;
}

export async function submitDevnet(id: string, signed: string, wallet: string, kind: "trade" | "reserve") {
  await ensureDevnet();
  const row = getOrder(id, wallet);
  const order: DevnetOrder = JSON.parse(row.data);
  if (order.kind !== kind) throw new HttpError(400, "Unexpected devnet transaction.");
  if (row.status !== "built") throw new HttpError(409, "This transaction has already been submitted.");
  if (Date.now() - row.created > 120000) throw new HttpError(409, "This transaction expired. Please try again.");

  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(signed, "base64"));
    const original = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
    if (!Buffer.from(original.message.serialize()).equals(Buffer.from(tx.message.serialize()))) throw new Error("mismatch");
    // Restore the server's signature if the wallet returned only the user's signature.
    original.signatures.forEach((signature, i) => {
      if (signature.some(b => b !== 0)) tx.signatures[i] = signature;
    });
    if (!verifySigned(tx)) throw new Error("signature");
  } catch {
    throw new HttpError(400, "The signed transaction does not match the reviewed devnet transaction.");
  }
  const signature = encode58(tx.signatures[0]);
  const claimed = db().prepare("UPDATE devnet_orders SET status='submitting',signature=? WHERE id=? AND status='built'").run(signature, id);
  if (!claimed.changes) throw new HttpError(409, "This transaction has already been submitted.");

  if (kind === "reserve") {
    db().prepare("INSERT OR IGNORE INTO reserves(signature,wallet,cluster,destination,asset,amount,created) VALUES(?,?,?,?,?,?,?)")
      .run(signature, wallet, "devnet", order.destination!, order.asset!, order.amount!, Date.now());
  }
  try {
    await devnetRpc("sendTransaction", [encoded(tx), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
    db().prepare("UPDATE devnet_orders SET status='submitted' WHERE id=?").run(id);
  } catch (error) {
    db().prepare("UPDATE devnet_orders SET status='unknown' WHERE id=?").run(id);
    return { id, signature, status: "unknown", error: error instanceof Error ? error.message : "Submission could not be confirmed." };
  }
  return { id, signature, status: "submitted" };
}

function record(row: OrderRow, tx: any) {
  const order: DevnetOrder = JSON.parse(row.data);
  const parsed = parseTransaction(tx, row.wallet);
  let kind: ChainEvent["kind"] = parsed.kind;
  let valueUsd: number | null = null;
  let valueSource: ChainEvent["valueSource"] = null;

  if (tx.meta.err) kind = "failed";
  else if (order.kind === "trade" && order.quote) {
    const q = order.quote;
    kind = "swap";
    const cashChange = parsed.changes.find(c => c.mint === (q.side === "buy" ? q.inputMint : q.outputMint));
    valueUsd = cashChange ? Math.abs(cashChange.amount) : null;
    valueSource = valueUsd == null ? null : "execution";
  } else if (order.kind === "claim") {
    kind = "incoming";
    valueUsd = Number(order.amount);
    valueSource = "execution";
  } else if (order.kind === "reserve") {
    kind = "outgoing";
    valueUsd = Number(order.amount);
    valueSource = "execution";
  }

  // Tare usually pays rent for new token accounts, so only count SOL that the user actually spent.
  let changes = parsed.changes;
  const original = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
  if (!original.message.staticAccountKeys[0].equals(new PublicKey(row.wallet))) {
    changes = changes.filter(c => c.mint !== SOL);
  }
  if (!tx.meta.err && order.kind === "trade" && order.quote) {
    const q = order.quote;
    changes = changes.filter(c => c.mint === q.inputMint || c.mint === q.outputMint);
  }
  const event: ChainEvent = {
    ...parsed,
    changes,
    kind,
    feeUsd: parsed.feeSol === 0 ? 0 : order.solPrice != null ? parsed.feeSol * order.solPrice : null,
    valueUsd,
    valueSource,
  };
  transaction(() => {
    saveEvent(row.wallet, event);
    if (kind !== "failed" && (order.kind === "claim" || order.kind === "reserve")) {
      db().prepare("INSERT OR IGNORE INTO devnet_annotations(wallet,signature,data) VALUES(?,?,?)")
        .run(row.wallet, event.signature, JSON.stringify({ label: "own" }));
    }
    db().prepare("UPDATE devnet_orders SET status=? WHERE id=?").run(kind === "failed" ? "failed" : "confirmed", row.id);
  });
  invalidate("devnet-holdings:" + row.wallet);
  return kind === "failed" ? "failed" : "confirmed";
}

async function settle(row: OrderRow) {
  if (row.status === "confirmed" || row.status === "failed") return { status: row.status, signature: row.signature };
  if (!row.signature) return { status: row.status, signature: null };
  const tx = await getChainTransaction(row.signature, "devnet");
  if (tx) return { status: record(row, tx), signature: row.signature };

  const order: DevnetOrder = JSON.parse(row.data);
  const height = await devnetRpc<number>("getBlockHeight", [{ commitment: "confirmed" }]);
  if (height > order.lastValidBlockHeight) {
    const statuses = await devnetRpc<{ value: (any | null)[] }>("getSignatureStatuses", [[row.signature], { searchTransactionHistory: true }]);
    if (!statuses.value[0]) {
      db().prepare("UPDATE devnet_orders SET status='failed' WHERE id=?").run(row.id);
      return { status: "failed", signature: row.signature };
    }
  }
  return { status: "pending", signature: row.signature };
}

export async function devnetTradeStatus(id: string, wallet: string) {
  return settle(getOrder(id, wallet));
}

export async function reconcileDevnet(wallet: string) {
  const rows = db().prepare("SELECT * FROM devnet_orders WHERE wallet=? AND status IN ('submitting','submitted','unknown') ORDER BY created")
    .all(wallet) as unknown as OrderRow[];
  let processed = 0;
  for (const row of rows) {
    const result = await settle(row);
    if (result.status === "confirmed" || result.status === "failed") processed++;
  }
  const transfers = db().prepare(`SELECT r.signature,r.amount FROM reserves r
    WHERE r.wallet=? AND r.cluster='devnet' AND r.asset=? AND r.created>?
    AND NOT EXISTS (SELECT 1 FROM devnet_events e WHERE e.wallet=r.wallet AND e.signature=r.signature)
    ORDER BY r.created DESC LIMIT 20`).all(wallet, SOL, Date.now() - 7 * 86400000) as { signature: string; amount: string }[];
  for (const transfer of transfers) {
    const tx = await getChainTransaction(transfer.signature, "devnet");
    if (!tx) continue;
    const parsed = parseTransaction(tx, wallet);
    const sol = await getToken(SOL).catch(() => null);
    const price = sol?.price ?? null;
    saveEvent(wallet, {
      ...parsed,
      kind: tx.meta.err ? "failed" : "outgoing",
      feeUsd: price == null ? null : parsed.feeSol * price,
      valueUsd: price == null || tx.meta.err ? null : Number(transfer.amount) * price,
      valueSource: price == null || tx.meta.err ? null : "execution",
    });
    if (!tx.meta.err) {
      db().prepare("INSERT OR IGNORE INTO devnet_annotations(wallet,signature,data) VALUES(?,?,?)")
        .run(wallet, transfer.signature, JSON.stringify({ label: "own" }));
    }
    invalidate("devnet-holdings:" + wallet);
    processed++;
  }
  return processed;
}

export function devnetSyncState(wallet: string) {
  const pending = db().prepare("SELECT COUNT(*) AS n FROM devnet_orders WHERE wallet=? AND status IN ('submitting','submitted','unknown')")
    .get(wallet) as { n: number };
  const count = getEvents(wallet).length;
  return { started: count > 0, complete: pending.n === 0, pending: pending.n, updatedAt: null };
}

export async function devnetReserveStatus(wallet: string, signature: string) {
  const row = db().prepare("SELECT * FROM devnet_orders WHERE wallet=? AND signature=?").get(wallet, signature) as OrderRow | undefined;
  if (!row) return null;
  const result = await settle(row);
  return { status: result.status };
}

const claiming = new Set<string>();

export async function claimDevnet(wallet: string) {
  await ensureDevnet();
  if (claiming.has(wallet)) throw new HttpError(409, "Test funds are already being sent to this wallet.");
  claiming.add(wallet);
  try {
    await reconcileDevnet(wallet);
    const pending = db().prepare("SELECT id FROM devnet_orders WHERE wallet=? AND status IN ('submitting','submitted','unknown') LIMIT 1").get(wallet);
    if (pending) throw new HttpError(409, "A previous devnet transaction is still pending. Please wait and try again.");

    const cash = await ensureMint(USDC, undefined, wallet);
    const owner = new PublicKey(wallet), mint = new PublicKey(cash.mint);
    const current = await tokenBalance(owner, mint);
    if (current >= 100_000_000n) throw new HttpError(400, "You can get more test dollars when your balance is below 100 tUSD.");

    const recent = db().prepare(`SELECT COUNT(*) AS n FROM devnet_orders
      WHERE created>? AND status!='failed' AND json_extract(data,'$.kind')='claim'`).get(Date.now() - 86400000) as { n: number };
    if (recent.n >= 200) throw new HttpError(429, "The daily devnet funding limit has been reached. Please try again tomorrow.");
    const own = db().prepare(`SELECT COUNT(*) AS n FROM devnet_orders
      WHERE wallet=? AND created>? AND status!='failed' AND json_extract(data,'$.kind')='claim'`)
      .get(wallet, Date.now() - 86400000) as { n: number };
    if (own.n >= 5) throw new HttpError(429, "This wallet has reached its daily limit for test dollars.");

    const payer = await feePayer(wallet);
    const id = randomUUID();
    const amount = 1000;
    const { tx, lastValidBlockHeight } = await compile(payer, [
      createAta(payer, owner, mint),
      mintTo(mint, owner, BigInt(amount) * 1_000_000n),
    ]);
    if (!payer.equals(treasury().publicKey)) throw new HttpError(503, "Tare's devnet funding is temporarily unavailable. Please try again later.");
    const signature = encode58(tx.signatures[0]);
    saveOrder(id, wallet, { kind: "claim", transaction: encoded(tx), lastValidBlockHeight, solPrice: null, amount: String(amount) });
    db().prepare("UPDATE devnet_orders SET status='submitting',signature=? WHERE id=?").run(signature, id);
    try {
      await devnetRpc("sendTransaction", [encoded(tx), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
      db().prepare("UPDATE devnet_orders SET status='submitted' WHERE id=?").run(id);
    } catch (error) {
      db().prepare("UPDATE devnet_orders SET status='unknown' WHERE id=?").run(id);
      throw error;
    }
    const confirmed = await waitFor(signature);
    if (!confirmed) return { signature, status: "pending" };
    const status = record(getOrder(id, wallet), confirmed);
    if (status === "failed") throw new HttpError(502, "The devnet funding transaction failed. Please try again.");
    return { signature, status };
  } finally {
    claiming.delete(wallet);
  }
}

export async function buildDevnetReserve(wallet: string, destination: string, amount: string) {
  await ensureDevnet();
  const cash = findDevnetMint(USDC);
  if (!cash) throw new HttpError(400, "Get devnet test dollars before moving a reserve.");
  let raw: bigint;
  try { raw = BigInt(toRaw(amount, DECIMALS)); }
  catch (e) { throw new HttpError(400, (e as Error).message); }
  const owner = new PublicKey(wallet), target = new PublicKey(destination), mint = new PublicKey(cash.mint);
  if (await tokenBalance(owner, mint) < raw) throw new HttpError(400, "Your wallet does not have enough tUSD.");
  const payer = await feePayer(wallet);
  const id = randomUUID();
  const { tx, lastValidBlockHeight } = await compile(payer, [
    createAta(payer, target, mint),
    new TransactionInstruction({
      programId: PROGRAM,
      keys: [
        { pubkey: associated(owner, mint), isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: associated(target, mint), isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
      ],
      data: amountData(12, raw, true),
    }),
  ]);
  const sol = await getToken(SOL).catch(() => null);
  saveOrder(id, wallet, {
    kind: "reserve", transaction: encoded(tx), lastValidBlockHeight, solPrice: sol?.price ?? null,
    destination, asset: cash.mint, amount,
  });
  return { id, transaction: encoded(tx) };
}

export async function devnetMarketTrades(mint: string) {
  const known = findDevnetMint(mint);
  if (!known) return [];
  const rows = db().prepare(`SELECT data,signature FROM devnet_orders
    WHERE status='confirmed' AND json_extract(data,'$.kind')='trade'
    AND (json_extract(data,'$.quote.inputMint')=? OR json_extract(data,'$.quote.outputMint')=?)
    ORDER BY created DESC LIMIT 30`).all(known.mint, known.mint) as { data: string; signature: string }[];
  return rows.map(r => {
    const order: DevnetOrder = JSON.parse(r.data);
    const q = order.quote!;
    const event = db().prepare("SELECT data FROM devnet_events WHERE signature=? LIMIT 1").get(r.signature) as { data: string } | undefined;
    const e: ChainEvent | null = event ? JSON.parse(event.data) : null;
    const usd = q.side === "buy" ? q.input : q.output;
    const quantity = q.side === "buy" ? q.output : q.input;
    return { signature: r.signature, time: new Date((e?.time ?? 0) * 1000).toISOString(), side: q.side, usd, price: usd / quantity };
  });
}

export async function devnetFundingStatus(maintain = false) {
  await ensureDevnet();
  const address = treasury().publicKey.toBase58();
  let funds = await balance(address);
  if (maintain && funds < 20_000_000) {
    await refillTreasury();
    funds = await balance(address);
  }
  return { balanceSol: funds / 1e9, low: funds < 20_000_000 };
}
