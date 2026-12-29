import "server-only";
import { separateTip } from "../tips";
import { AsyncLocalStorage } from "node:async_hooks";
import { cached, HttpError } from "./http";
import { db, getEvents, saveEvent, transaction } from "./db";
import { getTokens, historicalSol, historicalValue, queued } from "./market";
import { historicalToken, prefetchHistorical, type PriceRequest } from "./history";
import { fromRaw } from "../format";
import { USDC, SOL, STABLES, TOKEN_2022, TOKEN_PROGRAM, type ChainEvent, type Holding } from "../types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = Record<string, any>;
export type Cluster = "mainnet" | "devnet";

const rpcLimits = new Map<Cluster, { active: number; waiting: (() => void)[] }>();

async function parallelRead<T>(cluster: Cluster, fn: () => Promise<T>): Promise<T> {
  let limit = rpcLimits.get(cluster);
  if (!limit) {
    limit = { active: 0, waiting: [] };
    rpcLimits.set(cluster, limit);
  }
  const state = limit;
  if (state.active >= 3) await new Promise<void>(resolve => state.waiting.push(resolve));
  else state.active++;
  try {
    await queued("rpc-start:" + cluster, 120, async () => undefined);
    return await fn();
  } finally {
    const next = state.waiting.shift();
    if (next) next();
    else state.active--;
  }
}

let publicTransactionCooldown = 0;
let publicTransactionQueue: Promise<void> = Promise.resolve();
let lastPublicTransaction = 0;

function pacePublicTransaction(): Promise<void> {
  const next = publicTransactionQueue.then(async () => {
    while (true) {
      const wait = Math.max(lastPublicTransaction + 1050, publicTransactionCooldown) - Date.now();
      if (wait <= 0) break;
      await new Promise(r => setTimeout(r, wait));
    }
    lastPublicTransaction = Date.now();
  });
  publicTransactionQueue = next.catch(() => undefined);
  return next;
}

export async function rpc<T>(method: string, params: unknown[], cluster: Cluster = "mainnet"): Promise<T> {
  const primary = cluster === "devnet"
    ? process.env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com"
    : process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const urls = [primary];
  if (cluster === "mainnet" && !["sendTransaction", "requestAirdrop"].includes(method)) {
    // PublicNode may not retain historical transactions.
    if (method === "getTransaction") urls.push(primary, primary);
    else {
      if (process.env.SOLANA_RPC_URL) urls.push(primary);
      // PublicNode blocks token account lookups.
      urls.push(method === "getTokenAccountsByOwner" ? "https://api.mainnet-beta.solana.com" : "https://solana-rpc.publicnode.com");
    }
  }
  if (cluster === "devnet" && !process.env.SOLANA_DEVNET_RPC_URL && !["sendTransaction", "requestAirdrop"].includes(method)) {
    urls.push("https://devnet.rpcpool.com", "https://solana-devnet.api.onfinality.io/public");
  }
  let lastError = "Solana RPC is unavailable.";
  for (let attempt = 0; attempt < 3; attempt++) {
    const url = urls[Math.min(attempt, urls.length - 1)];
    try {
      const request = async () => {
        const limited = cluster === "mainnet" && method === "getTransaction" && url === "https://api.mainnet-beta.solana.com";
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(15000),
          cache: "no-store",
        });
        if (limited && res.status === 429) {
          const retry = Number(res.headers.get("retry-after"));
          const delay = Number.isFinite(retry) && retry > 0 ? Math.min(retry, 10) * 1000 : 10000;
          publicTransactionCooldown = Math.max(publicTransactionCooldown, Date.now() + delay);
        }
        if (!res.ok) throw new Error(`Solana RPC returned ${res.status}.`);
        const data = await res.json();
        if (limited && data.error?.code === 429) {
          publicTransactionCooldown = Math.max(publicTransactionCooldown, Date.now() + 10000);
        }
        return data;
      };
      if (cluster === "mainnet" && method === "getTransaction" && url === "https://api.mainnet-beta.solana.com") {
        await pacePublicTransaction();
      }
      const result = ["sendTransaction", "requestAirdrop"].includes(method)
        ? await queued("rpc:" + cluster, 100, request)
        : await parallelRead(cluster, request);
      if (result.error) {
        lastError = result.error.message || lastError;
        if (method === "sendTransaction" || method === "requestAirdrop") throw new HttpError(400, lastError);
        if (result.error.code !== 429 && !/rate|limit|timeout/i.test(lastError)) throw new HttpError(502, lastError);
      } else return result.result as T;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      lastError = error instanceof Error ? error.message : lastError;
      if (method === "sendTransaction" || method === "requestAirdrop") break;
    }
    await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
  }
  throw new HttpError(502, lastError);
}

export async function getChainTransaction(signature: string, cluster: Cluster = "mainnet") {
  const params = [signature, {
    encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed",
  }];
  const tx = await rpc<Raw | null>("getTransaction", params, cluster);
  if (tx || cluster !== "mainnet") return tx;
  await new Promise(r => setTimeout(r, 1000));
  return rpc<Raw | null>("getTransaction", params, cluster);
}

export async function holdings(wallet: string) {
  return cached("holdings:" + wallet, 15000, async () => {
    const [balance, standard, extended] = await Promise.all([
      rpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }]),
      rpc<{ value: Raw[] }>("getTokenAccountsByOwner", [wallet, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
      rpc<{ value: Raw[] }>("getTokenAccountsByOwner", [wallet, { programId: TOKEN_2022 }, { encoding: "jsonParsed", commitment: "confirmed" }]),
    ]);
    const map = new Map<string, { raw: bigint; decimals: number }>();
    map.set(SOL, { raw: BigInt(balance.value), decimals: 9 });
    for (const account of [...standard.value, ...extended.value]) {
      const info = account.account.data.parsed.info;
      const raw = BigInt(info.tokenAmount.amount);
      if (raw === 0n) continue;
      const previous = map.get(info.mint);
      map.set(info.mint, { raw: raw + (previous?.raw ?? 0n), decimals: info.tokenAmount.decimals });
    }
    let warnings: string[] = [];
    let tokens: Awaited<ReturnType<typeof getTokens>> = [];
    try {
      tokens = await getTokens([...map.keys()]);
    } catch {
      warnings = ["Token prices are temporarily unavailable. Balances below come directly from Solana."];
    }
    if (!warnings.length && tokens.length && !tokens.some(t => t.mint === SOL)) {
      warnings = ["Some token prices are temporarily unavailable. Refresh to try again."];
    }
    const metadata = new Map(tokens.map(t => [t.mint, t]));
    const list: Holding[] = [...map].map(([mint, b]) => {
      const token = metadata.get(mint) ?? null;
      const amount = fromRaw(b.raw, b.decimals);
      return { mint, raw: b.raw.toString(), amount, decimals: b.decimals, token, value: token?.price != null ? amount * token.price : null };
    });
    list.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    return { wallet, holdings: list, warnings, updatedAt: Date.now() };
  });
}

export function publicActivity(wallet: string) {
  return cached("activity:" + wallet, 30000, async () => {
    const list = await rpc<Sig[]>("getSignaturesForAddress", [wallet, { limit: 15, commitment: "confirmed" }]);
    return list.map(s => ({ signature: s.signature, time: s.blockTime, failed: Boolean(s.err) }));
  });
}

export function parseTransaction(tx: Raw, wallet: string): Omit<ChainEvent, "feeUsd" | "valueUsd" | "valueSource"> {
  const meta = tx.meta;
  const keys: { pubkey: string; signer?: boolean }[] = tx.transaction.message.accountKeys.map((k: any) =>
    typeof k === "string" ? { pubkey: k } : k);
  const index = keys.findIndex(k => k.pubkey === wallet);
  // The first trade to pay Tare's fee also opens the fee account. Record that cost as part of the network fee.
  const feeRent = index !== 0 || meta.err || !process.env.FEE_WALLET || process.env.FEE_WALLET === wallet ? 0 : (meta.postTokenBalances ?? [])
    .filter((b: Raw) => b.owner === process.env.FEE_WALLET && b.mint === USDC && Number(meta.preBalances[b.accountIndex]) === 0)
    .reduce((sum: number, b: Raw) => sum + Number(meta.postBalances[b.accountIndex]), 0);
  const feeSol = index === 0 ? (Number(meta.fee || 0) + feeRent) / 1e9 : 0;
  const base = {
    signature: String(tx.transaction.signatures[0]),
    slot: Number(tx.slot),
    time: Number(tx.blockTime || 0),
    feeSol,
  };
  if (meta.err) return { ...base, kind: "failed", changes: [] };

  const deltas = new Map<string, number>();
  const tokenAccounts = new Set<number>();
  const add = (mint: string, n: number) => deltas.set(mint, (deltas.get(mint) ?? 0) + n);
  for (const [list, sign] of [[meta.preTokenBalances ?? [], -1], [meta.postTokenBalances ?? [], 1]] as const) {
    for (const b of list) {
      if (b.owner !== wallet) continue;
      tokenAccounts.add(b.accountIndex);
      add(b.mint, sign * Number(b.uiTokenAmount.amount) / 10 ** b.uiTokenAmount.decimals);
    }
  }

  if (index >= 0) {
    let lamports = Number(meta.postBalances[index]) - Number(meta.preBalances[index]) + (index === 0 ? Number(meta.fee || 0) + feeRent : 0);
    // Remove rent deposits and refunds for the wallet's token accounts.
    for (const i of tokenAccounts) {
      const pre = Number(meta.preBalances[i] ?? 0), post = Number(meta.postBalances[i] ?? 0);
      if (pre === 0 && post > 0) lamports += post;
      if (pre > 0 && post === 0) lamports -= pre;
    }
    add(SOL, lamports / 1e9);
  }

  const { changes, tip } = separateTip([...deltas]
    .filter(([mint, n]) => Math.abs(n) > (mint === SOL ? 0.000000001 : 1e-12))
    .map(([mint, amount]) => ({ mint, amount })));

  let kind: ChainEvent["kind"] = "other";
  const negative = changes.filter(c => c.amount < 0).length;
  const positive = changes.filter(c => c.amount > 0).length;
  if (!changes.length) kind = "other";
  else if (negative === 1 && positive === 1) {
    const instructions = [
      ...(tx.transaction.message.instructions ?? []),
      ...(meta.innerInstructions ?? []).flatMap((i: Raw) => i.instructions ?? []),
    ];
    const simplePrograms = new Set([TOKEN_PROGRAM, TOKEN_2022, "11111111111111111111111111111111",
      "ComputeBudget111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"]);
    kind = instructions.some((i: Raw) => i.programId && !simplePrograms.has(i.programId)) ? "swap" : "other";
  } else if (negative === 0) kind = "incoming";
  else if (positive === 0) kind = "outgoing";
  return { ...base, feeSol: feeSol + tip, kind, changes };
}

function priceRequests(parsed: ReturnType<typeof parseTransaction>): PriceRequest[] {
  const requests: PriceRequest[] = [];
  if (parsed.feeSol > 0) requests.push({ mint: SOL, time: parsed.time });
  if (parsed.kind === "swap") {
    const stable = parsed.changes.find(c => STABLES.has(c.mint));
    if (!stable) for (const c of parsed.changes) requests.push({ mint: c.mint, time: parsed.time });
  } else if (parsed.kind === "incoming" || parsed.kind === "outgoing") {
    for (const c of parsed.changes) requests.push({ mint: c.mint, time: parsed.time });
  }
  return requests;
}

export async function valueEvent(parsed: ReturnType<typeof parseTransaction>): Promise<ChainEvent> {
  await prefetchHistorical(priceRequests(parsed));
  let feeUsd: number | null = parsed.feeSol === 0 ? 0 : null;
  if (parsed.feeSol > 0) {
    const sol = await historicalSol(parsed.time);
    if (sol != null) feeUsd = parsed.feeSol * sol;
  }
  let valueUsd: number | null = null;
  let valueSource: ChainEvent["valueSource"] = null;

  const stable = parsed.changes.filter(c => STABLES.has(c.mint));
  if (parsed.kind === "swap") {
    const priority = (mint: string) => STABLES.has(mint) ? 0 : mint === SOL ? 1 : 2;
    const candidates = [...parsed.changes].sort((a, b) => priority(a.mint) - priority(b.mint));
    for (const c of stable.length ? stable : candidates) {
      const value = await historicalValue(c.mint, c.amount, parsed.time);
      if (value) { valueUsd = value.value; valueSource = value.source; break; }
    }
  } else if ((parsed.kind === "incoming" || parsed.kind === "outgoing") && parsed.changes.length > 0) {
    let total = 0, complete = true;
    let source: ChainEvent["valueSource"] = "stablecoin";
    const values: (number | undefined)[] = [];
    for (const c of parsed.changes) {
      let value: Awaited<ReturnType<typeof historicalValue>> = null;
      if (STABLES.has(c.mint) || c.mint === SOL) value = await historicalValue(c.mint, c.amount, parsed.time);
      else {
        // Unsolicited token transfers are common; use the batched price source for these.
        const p = await historicalToken(c.mint, parsed.time, parsed.kind === "outgoing" && parsed.changes.length === 1);
        if (p != null) value = { value: Math.abs(c.amount) * p, source: "historical" };
      }
      if (!value) {
        complete = false;
        values.push(undefined);
        continue;
      }
      total += value.value;
      values.push(value.value);
      if (value.source === "historical") source = "historical";
    }
    if (parsed.changes.length > 1) {
      parsed = { ...parsed, changes: parsed.changes.map((c, i) => values[i] == null ? c : { ...c, valueUsd: values[i] }) };
    }
    if (complete) {
      valueUsd = total;
      valueSource = source;
    }
  }
  return { ...parsed, feeUsd, valueUsd, valueSource, valuationAttemptedAt: Date.now() };
}

interface Sig { signature: string; slot: number; err: unknown; blockTime: number | null }

const syncing = new Set<string>();
const publicScope = new AsyncLocalStorage<boolean>();

export function publicKey(wallet: string) {
  return "public:" + wallet;
}

function storageKey(wallet: string) {
  return publicScope.getStore() ? publicKey(wallet) : wallet;
}

export function withPublicReview<T>(fn: () => T): T {
  return publicScope.run(true, fn);
}

export function isSyncing(key: string) {
  return syncing.has(key);
}

function rememberTokenAccounts(wallet: string, accounts: string[]) {
  const insert = db().prepare("INSERT OR IGNORE INTO sync_accounts(wallet,account) VALUES(?,?)");
  const owner = wallet.startsWith("public:") ? wallet.slice(7) : wallet;
  for (const account of accounts) if (account !== owner) insert.run(wallet, account);
}

function transactionTokenAccounts(tx: Raw, wallet: string): string[] {
  const keys: string[] = tx.transaction.message.accountKeys.map((k: any) => typeof k === "string" ? k : k.pubkey);
  const accounts = new Set<string>();
  for (const b of [...(tx.meta.preTokenBalances ?? []), ...(tx.meta.postTokenBalances ?? [])]) {
    if (b.owner === wallet && keys[b.accountIndex]) accounts.add(keys[b.accountIndex]);
  }
  return [...accounts];
}

async function scanTokenAccounts(wallet: string, mode: "latest" | "older") {
  const key = storageKey(wallet);
  const database = db();
  if (mode === "latest") {
    database.prepare("UPDATE sync_accounts SET refresh=1 WHERE wallet=? AND initialized=1").run(key);
  }
  const pending = () => (database.prepare("SELECT COUNT(*) AS n FROM pending_events WHERE wallet=?").get(key) as { n: number }).n;
  if (pending() >= 30) return;

  if (mode === "latest" || pending() === 0) {
    const accounts = await cached("token-accounts:" + wallet, 60000, async () => {
      const result: string[] = [];
      for (const programId of [TOKEN_PROGRAM, TOKEN_2022]) {
        const data = await rpc<{ value: { pubkey: string }[] }>("getTokenAccountsByOwner", [
          wallet, { programId }, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" },
        ]);
        result.push(...data.value.map(a => a.pubkey));
      }
      return result;
    });
    rememberTokenAccounts(key, accounts);
  }

  const rows = database.prepare(`SELECT * FROM sync_accounts WHERE wallet=? AND (complete=0 OR refresh=1)
    ORDER BY initialized, rowid LIMIT 6`).all(key) as unknown as
    { account: string; cursor: string | null; head: string | null; initialized: number; complete: number; refresh: number }[];

  const enqueue = (list: Sig[]) => {
    for (const s of list) {
      database.prepare(`INSERT OR IGNORE INTO pending_events(wallet,signature,slot)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM events WHERE wallet=? AND signature=?)`)
        .run(key, s.signature, s.slot, key, s.signature);
    }
  };

  for (const row of rows) {
    if (pending() >= 30) break;
    if (!row.initialized || (!row.complete && !row.refresh)) {
      const options: Raw = { limit: 30, commitment: "confirmed" };
      if (row.cursor) options.before = row.cursor;
      const list = await rpc<Sig[]>("getSignaturesForAddress", [row.account, options]);
      transaction(() => {
        enqueue(list);
        database.prepare("UPDATE sync_accounts SET cursor=?,head=?,initialized=1,complete=?,refresh=0 WHERE wallet=? AND account=?")
          .run(list.at(-1)?.signature ?? row.cursor, row.initialized ? row.head : list[0]?.signature ?? null,
            list.length < 30 ? 1 : 0, key, row.account);
      });
    } else {
      const found: Sig[] = [];
      let before: string | undefined;
      let newest: string | undefined;
      let reached = false;
      for (let page = 0; page < 10; page++) {
        const options: Raw = { limit: 100, commitment: "confirmed" };
        if (before) options.before = before;
        if (row.head) options.until = row.head;
        const list = await rpc<Sig[]>("getSignaturesForAddress", [row.account, options]);
        if (page === 0) newest = list[0]?.signature;
        found.push(...list);
        if (list.length < 100) { reached = true; break; }
        before = list.at(-1)!.signature;
      }
      if (!reached) throw new HttpError(409, "Too many new token transactions to sync at once. Please contact support.");
      transaction(() => {
        enqueue(found);
        database.prepare("UPDATE sync_accounts SET head=?,refresh=0 WHERE wallet=? AND account=?")
          .run(newest ?? row.head, key, row.account);
      });
    }
  }
}

export function syncState(wallet: string) {
  const state = db().prepare("SELECT cursor,complete,updated FROM sync_state WHERE wallet=?").get(wallet) as
    { cursor: string | null; complete: number; updated: number } | undefined;
  const pending = db().prepare("SELECT COUNT(*) AS n FROM pending_events WHERE wallet=?").get(wallet) as { n: number };
  const accounts = db().prepare("SELECT COUNT(*) AS n FROM sync_accounts WHERE wallet=? AND (complete=0 OR refresh=1)").get(wallet) as { n: number };
  return {
    started: Boolean(state),
    complete: Boolean(state?.complete) && pending.n === 0 && accounts.n === 0,
    pending: pending.n,
    updatedAt: state?.updated ?? null,
  };
}

export async function syncWallet(wallet: string, mode: "latest" | "older" = "latest") {
  const key = storageKey(wallet);
  if (syncing.has(key)) throw new HttpError(409, "This wallet is already syncing.");
  syncing.add(key);
  try {
    const database = db();
    const state = database.prepare("SELECT cursor,complete FROM sync_state WHERE wallet=?").get(key) as
      { cursor: string | null; complete: number } | undefined;
    const pendingCount = () => (database.prepare("SELECT COUNT(*) AS n FROM pending_events WHERE wallet=?").get(key) as { n: number }).n;
    const known = (sig: string) => Boolean(
      database.prepare("SELECT 1 FROM events WHERE wallet=? AND signature=?").get(key, sig) ||
      database.prepare("SELECT 1 FROM pending_events WHERE wallet=? AND signature=?").get(key, sig));

    const enqueue = (list: Sig[]) => {
      for (const s of list) {
        if (!known(s.signature)) database.prepare("INSERT INTO pending_events(wallet,signature,slot) VALUES(?,?,?)").run(key, s.signature, s.slot);
      }
    };

    if (mode === "older" || !state) {
      if (!pendingCount() || !state) {
        if (!state || !state.complete) {
          const options: Raw = { limit: 30, commitment: "confirmed" };
          if (state?.cursor) options.before = state.cursor;
          const list = await rpc<Sig[]>("getSignaturesForAddress", [wallet, options]);
          transaction(() => {
            enqueue(list);
            if (!state && list[0]) database.prepare("INSERT OR REPLACE INTO sync_heads(wallet,signature) VALUES(?,?)").run(key, list[0].signature);
            database.prepare(`INSERT INTO sync_state(wallet,cursor,complete,updated) VALUES(?,?,?,?)
              ON CONFLICT(wallet) DO UPDATE SET cursor=excluded.cursor,complete=excluded.complete,updated=excluded.updated`)
              .run(key, list.at(-1)?.signature ?? state?.cursor ?? null, list.length < 30 ? 1 : 0, Date.now());
          });
        }
      }
    } else {
      // Walk back from the newest transaction to the previously imported history.
      let before: string | undefined;
      const found: Sig[] = [];
      let reachedKnown = false;
      const head = database.prepare("SELECT signature FROM sync_heads WHERE wallet=?").get(key) as { signature: string } | undefined;
      let newest: string | undefined;
      for (let page = 0; page < 10; page++) {
        const list = await rpc<Sig[]>("getSignaturesForAddress", [wallet, {
          limit: 100, commitment: "confirmed", ...(before ? { before } : {}),
        }]);
        if (page === 0) newest = list[0]?.signature;
        for (const s of list) {
          if (head ? s.signature === head.signature : known(s.signature)) { reachedKnown = true; break; }
          found.push(s);
        }
        if (reachedKnown || list.length < 100) { reachedKnown = true; break; }
        before = list.at(-1)!.signature;
      }
      if (!reachedKnown) throw new HttpError(409, "Too many new transactions to sync at once. Please contact support.");
      transaction(() => {
        enqueue(found);
        if (newest) database.prepare("INSERT INTO sync_heads(wallet,signature) VALUES(?,?) ON CONFLICT(wallet) DO UPDATE SET signature=excluded.signature").run(key, newest);
      });
    }

    let processed = 0;
    let failure: string | null = null;
    const walletState = database.prepare("SELECT complete FROM sync_state WHERE wallet=?").get(key) as { complete: number } | undefined;
    if (walletState?.complete) {
      try { await scanTokenAccounts(wallet, mode); }
      catch (error) { failure = error instanceof Error ? error.message : "Could not load token account history."; }
    } else if (mode === "latest") {
      database.prepare("UPDATE sync_accounts SET refresh=1 WHERE wallet=? AND initialized=1").run(key);
    }
    const pending = database.prepare("SELECT signature FROM pending_events WHERE wallet=? ORDER BY slot DESC LIMIT 30").all(key) as { signature: string }[];
    const started = Date.now();
    for (let offset = 0; offset < pending.length && !failure; offset += 10) {
      if (processed > 0 && Date.now() - started > 25000) break;
      const group: ReturnType<typeof parseTransaction>[] = [];
      const fetched = await Promise.allSettled(pending.slice(offset, offset + 10).map(async ({ signature }) => {
        const tx = await getChainTransaction(signature);
        if (!tx) throw new HttpError(502, "A transaction is not yet available from Solana. Sync again to retry.");
        return tx;
      }));
      for (const result of fetched) {
        try {
          if (result.status === "rejected") throw result.reason;
          const tx = result.value;
          const parsed = parseTransaction(tx, wallet);
          rememberTokenAccounts(key, transactionTokenAccounts(tx, wallet));
          group.push(parsed);
        } catch (error) {
          failure = error instanceof Error ? error.message : "Could not load transaction.";
        }
      }
      await prefetchHistorical(group.flatMap(priceRequests));
      for (const parsed of group) {
        try {
          const event = await valueEvent(parsed);
          transaction(() => {
            saveEvent(key, event);
            database.prepare("DELETE FROM pending_events WHERE wallet=? AND signature=?").run(key, parsed.signature);
          });
          processed++;
        } catch (error) {
          failure = error instanceof Error ? error.message : "Could not save transaction.";
          break;
        }
      }
    }

    if (!failure && Date.now() - started < 25000) {
      const now = Date.now();
      const missing = getEvents(key).filter(e =>
        e.kind !== "failed" &&
        ((e.valueUsd == null && ["swap", "incoming", "outgoing"].includes(e.kind) && e.changes.length > 0) || e.feeUsd == null) &&
        (!e.valuationAttemptedAt || now - e.valuationAttemptedAt > 24 * 3600000))
        .sort((a, b) => Number(b.kind === "swap") - Number(a.kind === "swap"))
        .slice(0, 20);
      if (missing.length) {
        await prefetchHistorical(missing.flatMap(priceRequests));
        for (const e of missing) {
          if (Date.now() - started > 35000) break;
          const valued = await valueEvent(e);
          const updated: ChainEvent = {
            ...e,
            feeUsd: e.feeUsd ?? valued.feeUsd,
            valuationAttemptedAt: Date.now(),
          };
          if (e.valueUsd == null) {
            updated.valueUsd = valued.valueUsd;
            updated.valueSource = valued.valueSource;
            updated.changes = valued.changes;
          }
          // Do not recreate data if the account was deleted while syncing.
          database.prepare("UPDATE events SET data=? WHERE wallet=? AND signature=? AND data=?")
            .run(JSON.stringify(updated), key, e.signature, JSON.stringify(e));
        }
      }
    }
    database.prepare("UPDATE sync_state SET updated=? WHERE wallet=?").run(Date.now(), key);
    return { processed, failure, ...syncState(key), total: getEvents(key).length };
  } finally {
    syncing.delete(key);
  }
}
