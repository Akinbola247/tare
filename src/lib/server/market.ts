import "server-only";
import { cached, external, HttpError } from "./http";
import { db } from "./db";
import { isAddress } from "../format";
import { SOL, STABLES, type Candle, type Token } from "../types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = Record<string, any>;

const queues = new Map<string, Promise<unknown>>();
const lastCall = new Map<string, number>();

export function queued<T>(name: string, interval: number, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(name) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const wait = (lastCall.get(name) ?? 0) + interval - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastCall.set(name, Date.now());
    return fn();
  });
  queues.set(name, next);
  return next;
}

/** Requests per second allowed by the Jupiter plan. The free plan allows one. */
function jupiterRate() {
  const rate = Number(process.env.JUPITER_RPS);
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}

const JUPITER = "https://api.jup.ag", JUPITER_LITE = "https://lite-api.jup.ag";

export async function jupiter<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = process.env.JUPITER_API_KEY;
  const headers = { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(key ? { "x-api-key": key } : {}) };
  const request = (base: string, interval: number) =>
    queued("jupiter:" + base, interval, () => external<T>(base + path, { ...init, headers }, "Jupiter"));
  if (key) return request(JUPITER, 1000 / jupiterRate());

  // Without a key, keep quotes apart from market data so that browsing doesn't use up the quote limit.
  const hosts: [string, number][] = [[JUPITER, 2000], [JUPITER_LITE, 350]];
  if (!path.startsWith("/swap/")) hosts.reverse();
  try {
    return await request(...hosts[0]);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 429) throw error;
    return request(...hosts[1]);
  }
}

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function normalize(t: Raw): Token {
  return {
    mint: t.id,
    name: t.id === SOL ? "Solana" : t.name || t.symbol || t.id,
    symbol: t.id === SOL ? "SOL" : t.symbol || t.id.slice(0, 4),
    icon: typeof t.icon === "string" && t.icon.startsWith("https://") ? t.icon : null,
    decimals: Number(t.decimals),
    price: num(t.usdPrice),
    change: num(t.stats24h?.priceChange),
    liquidity: num(t.liquidity),
    volume: t.stats24h ? (num(t.stats24h.buyVolume) ?? 0) + (num(t.stats24h.sellVolume) ?? 0) : null,
    marketCap: num(t.mcap),
    holders: num(t.holderCount),
    verified: Boolean(t.isVerified),
    tags: Array.isArray(t.tags) ? t.tags : [],
    organicScore: num(t.organicScore),
    mintAuthorityDisabled: t.audit?.mintAuthorityDisabled ?? null,
    freezeAuthorityDisabled: t.audit?.freezeAuthorityDisabled ?? null,
    topHoldersPercentage: num(t.audit?.topHoldersPercentage),
  };
}

export function unique(tokens: Token[]): Token[] {
  return [...new Map(tokens.map(t => [t.mint, t])).values()];
}

const knownTokens = new Map<string, { token: Token; time: number }>();

function jupList(path: string, ttl = 60000) {
  return cached("jup:" + path, ttl, async () => {
    let data: Raw[];
    try {
      data = await jupiter<Raw[]>(path);
    } catch (error) {
      if (process.env.JUPITER_API_KEY) throw error;
      // Both public Jupiter hosts serve the same token data.
      try {
        data = await external<Raw[]>("https://api.jup.ag" + path, {}, "Jupiter");
      } catch {
        throw error;
      }
    }
    if (!Array.isArray(data)) throw new HttpError(502, "Jupiter returned an unexpected token list.");
    const tokens = data.filter(t => isAddress(t.id) && Number.isInteger(t.decimals)).map(normalize);
    const time = Date.now();
    for (const token of tokens) knownTokens.set(token.mint, { token, time });
    if (knownTokens.size > 5000) {
      for (const [mint, entry] of knownTokens) if (time - entry.time > 600000) knownTokens.delete(mint);
    }
    return tokens;
  });
}

export const CATEGORIES = ["all", "trending", "traded", "new", "major", "stocks", "meme", "stable", "defi", "lst", "rwa"] as const;
export type Category = typeof CATEGORIES[number];

async function broadMarket(): Promise<{ tokens: Token[]; warnings: string[] }> {
  return cached("broad-market", 120000, async () => {
    const paths = [
      "/tokens/v2/toporganicscore/24h?limit=100",
      "/tokens/v2/toptraded/24h?limit=100",
      "/tokens/v2/toptrending/24h?limit=100",
      "/tokens/v2/toptraded/1h?limit=100",
    ];
    const results = await Promise.allSettled(paths.map(p => jupList(p, 120000)));
    const tokens = unique(results.flatMap(r => r.status === "fulfilled" ? r.value : []));
    if (!tokens.length) throw new HttpError(502, "Market data is temporarily unavailable. Please try again.");
    return { tokens, warnings: results.some(r => r.status === "rejected") ? ["Some market lists could not be refreshed."] : [] };
  });
}

export async function searchTokens(query: string): Promise<Token[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  return cached("search:" + q, 60000, async () => {
    try {
      const found = await jupList("/tokens/v2/search?query=" + encodeURIComponent(q));
      if (found.length) return found;
    } catch (error) {
      if (!isAddress(q) && q.length < 2) throw error;
    }
    const data = await external<{ pairs: Raw[] | null }>(
      "https://api.dexscreener.com/latest/dex/search?q=" + encodeURIComponent(q), {}, "DexScreener");
    const mints = [...new Set((data.pairs ?? []).filter(p => p.chainId === "solana").map(p => p.baseToken.address as string))].slice(0, 30);
    if (!mints.length) return [];
    return getTokens(mints);
  });
}

interface MarketResult { tokens: Token[]; warnings: string[]; updatedAt: number }

function savedMarket(category: Category): MarketResult | null {
  const row = db().prepare("SELECT data,updated FROM market_cache WHERE key=?").get(category) as { data: string; updated: number } | undefined;
  if (!row || Date.now() - row.updated > 24 * 3600000) return null;
  return { tokens: JSON.parse(row.data), warnings: [], updatedAt: row.updated };
}

function saveMarket(category: Category, data: MarketResult) {
  if (!data.tokens.length) return;
  const previous = db().prepare("SELECT updated FROM market_cache WHERE key=?").get(category) as { updated: number } | undefined;
  if (previous && Date.now() - previous.updated < 60000) return;
  db().prepare("INSERT INTO market_cache(key,data,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,updated=excluded.updated")
    .run(category, JSON.stringify(data.tokens), data.updatedAt);
}

async function geckoMarket(category: Category): Promise<Token[]> {
  const endpoint = category === "new" ? "new_pools" : category === "traded" || category === "all" ? "pools" : "trending_pools";
  return cached("gecko-market:" + endpoint, 60000, async () => {
    const data = await queued("gecko", 1100, () => external<{ data: Raw[]; included?: Raw[] }>(
      `https://api.geckoterminal.com/api/v2/networks/solana/${endpoint}?include=base_token`, {}, "GeckoTerminal"));
    const included = new Map((data.included ?? []).filter(t => t.type === "token").map(t => [t.id, t.attributes]));
    const tokens: Token[] = [];
    for (const pool of data.data ?? []) {
      const t = included.get(pool.relationships?.base_token?.data?.id);
      const a = pool.attributes;
      if (!t || !a || !isAddress(t.address) || !Number.isInteger(t.decimals)) continue;
      tokens.push({
        mint: t.address,
        name: t.address === SOL ? "Solana" : t.name || t.symbol,
        symbol: t.address === SOL ? "SOL" : t.symbol,
        icon: typeof t.image_url === "string" && t.image_url.startsWith("https://") ? t.image_url : null,
        decimals: t.decimals,
        price: num(a.base_token_price_usd),
        change: num(a.price_change_percentage?.h24),
        liquidity: num(a.reserve_in_usd),
        volume: num(a.volume_usd?.h24),
        marketCap: num(a.market_cap_usd),
        holders: null,
        verified: false,
        tags: [],
        organicScore: null,
        mintAuthorityDisabled: null,
        freezeAuthorityDisabled: null,
        topHoldersPercentage: null,
      });
    }
    return unique(tokens);
  });
}

const fallbackMarkets = new Map<Category, Promise<MarketResult>>();

export async function markets(category: Category, query = ""): Promise<MarketResult> {
  if (query) return primaryMarkets(category, query);
  try {
    const result = await primaryMarkets(category);
    if (!result.warnings.length) saveMarket(category, result);
    else {
      const saved = savedMarket(category);
      if (saved) return {
        ...saved,
        warnings: ["Market data could not be fully refreshed. Showing the last complete list."],
      };
    }
    return result;
  } catch (error) {
    const running = fallbackMarkets.get(category);
    if (running) return running;
    const job = (async (): Promise<MarketResult> => {
      const saved = savedMarket(category);
      if (saved && Date.now() - saved.updatedAt < 10 * 60000) return {
        ...saved,
        warnings: ["Market data could not be refreshed. Showing the last successful update."],
      };
      if (["all", "new", "trending", "traded"].includes(category)) {
        try {
          const tokens = await geckoMarket(category);
          if (tokens.length) return {
            tokens,
            warnings: ["Jupiter is temporarily unavailable. Showing live market data from GeckoTerminal."],
            updatedAt: Date.now(),
          };
        } catch { /* use saved data below */ }
      }
      if (saved) return {
        ...saved,
        warnings: ["Market data could not be refreshed. Showing the last successful update."],
      };
      // Other categories retain their classification from previously saved market lists.
      const known = unique((db().prepare("SELECT data FROM market_cache WHERE updated>?").all(Date.now() - 24 * 3600000) as { data: string }[])
        .flatMap(r => JSON.parse(r.data) as Token[]));
      const tokens = filterCategory(known, category);
      if (tokens.length) {
        const oldest = db().prepare("SELECT MIN(updated) AS updated FROM market_cache WHERE updated>?").get(Date.now() - 24 * 3600000) as { updated: number };
        return {
          tokens,
          warnings: ["Market data could not be refreshed. Showing previously saved market data."],
          updatedAt: oldest.updated,
        };
      }
      throw error;
    })();
    fallbackMarkets.set(category, job);
    try { return await job; }
    finally { fallbackMarkets.delete(category); }
  }
}

async function primaryMarkets(category: Category, query = ""): Promise<MarketResult> {
  if (query) {
    const tokens = await searchTokens(query);
    return { tokens: filterCategory(tokens, category), warnings: [] as string[], updatedAt: Date.now() };
  }
  let tokens: Token[];
  let warnings: string[] = [];
  if (category === "trending") tokens = await jupList("/tokens/v2/toptrending/24h?limit=100");
  else if (category === "traded") tokens = await jupList("/tokens/v2/toptraded/24h?limit=100");
  else if (category === "new") tokens = await jupList("/tokens/v2/recent");
  else {
    const broad = await broadMarket();
    tokens = [...broad.tokens];
    warnings = [...broad.warnings];
    const extra: Partial<Record<Category, string[]>> = {
      stocks: ["xstock", "NVDAx", "TSLAx", "AAPLx"],
      stable: ["USDC", "USDT", "PYUSD", "USDG"],
      rwa: ["GLDx", "PAXG", "USDY", "OUSG"],
      lst: [],
    };
    if (category === "lst") {
      try { tokens.push(...await jupList("/tokens/v2/tag?query=lst", 300000)); }
      catch { warnings.push("Additional staking tokens could not be loaded."); }
    }
    const searches = extra[category] ?? [];
    const results = await Promise.allSettled(searches.map(q => jupList("/tokens/v2/search?query=" + encodeURIComponent(q), 300000)));
    for (const r of results) if (r.status === "fulfilled") tokens.push(...r.value);
    tokens = filterCategory(unique(tokens), category);
  }
  return { tokens, warnings, updatedAt: Date.now() };
}

function filterCategory(tokens: Token[], category: Category) {
  if (["all", "trending", "traded", "new"].includes(category)) return tokens;
  return tokens.filter(t => t.tags.includes(category) || (category === "stocks" && t.tags.includes("xstocks")));
}

export async function getTokens(mints: string[]): Promise<Token[]> {
  const distinct = [...new Set(mints)].filter(isAddress);
  const out: Token[] = [];
  const missing: string[] = [];
  for (const mint of distinct) {
    const known = knownTokens.get(mint);
    if (known && Date.now() - known.time < 30000) out.push(known.token);
    else missing.push(mint);
  }
  let failure: unknown = null;
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50).sort();
    try {
      out.push(...await jupList("/tokens/v2/search?query=" + encodeURIComponent(batch.join(",")), 30000));
    } catch (error) {
      failure = error;
      const unresolved: string[] = [];
      for (const mint of batch) {
        const known = knownTokens.get(mint);
        if (known && Date.now() - known.time < 600000) out.push(known.token);
        else unresolved.push(mint);
      }
      if (unresolved.length) {
        try { out.push(...await dexTokens(unresolved)); } catch { /* preserve the original error if nothing is available */ }
      }
    }
  }
  if (failure && !out.length) throw failure;
  return unique(out).filter(t => distinct.includes(t.mint));
}

async function dexTokens(mints: string[]): Promise<Token[]> {
  const { rpc } = await import("./chain");
  const result: Token[] = [];
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    const [pairs, accounts] = await Promise.all([
      external<Raw[]>("https://api.dexscreener.com/tokens/v1/solana/" + batch.join(","), {}, "DexScreener"),
      rpc<{ value: (Raw | null)[] }>("getMultipleAccounts", [batch, { encoding: "jsonParsed", commitment: "confirmed" }]),
    ]);
    batch.forEach((mint, index) => {
      const decimals = accounts.value[index]?.data?.parsed?.info?.decimals;
      if (!Number.isInteger(decimals)) return;
      const pair = (Array.isArray(pairs) ? pairs : [])
        .filter(p => p.chainId === "solana" && p.baseToken?.address === mint)
        .sort((a, b) => (num(b.liquidity?.usd) ?? 0) - (num(a.liquidity?.usd) ?? 0))[0];
      if (!pair) return;
      const image = pair.info?.imageUrl;
      result.push({
        mint, name: mint === SOL ? "Solana" : String(pair.baseToken.name),
        symbol: mint === SOL ? "SOL" : String(pair.baseToken.symbol),
        icon: typeof image === "string" && image.startsWith("https://") ? image : null,
        decimals, price: num(pair.priceUsd), change: num(pair.priceChange?.h24),
        liquidity: num(pair.liquidity?.usd), volume: num(pair.volume?.h24),
        marketCap: num(pair.marketCap), holders: null, verified: false, tags: [],
        organicScore: null, mintAuthorityDisabled: null, freezeAuthorityDisabled: null,
        topHoldersPercentage: null,
      });
    });
  }
  return result;
}

export async function getToken(mint: string): Promise<Token> {
  const token = (await getTokens([mint])).find(t => t.mint === mint);
  if (token) return token;
  throw new HttpError(404, "No market data was found for this Solana token.");
}

export interface Pool {
  address: string;
  dex: string;
  url: string;
  liquidity: number;
  volume: number;
  pair: string;
}

export function pools(mint: string): Promise<Pool[]> {
  return cached("pools:" + mint, 120000, async () => {
    const data = await external<Raw[]>("https://api.dexscreener.com/token-pairs/v1/solana/" + mint, {}, "DexScreener");
    return (Array.isArray(data) ? data : [])
      .filter(p => p.chainId === "solana" && p.pairAddress)
      .map(p => ({
        address: p.pairAddress as string,
        dex: String(p.dexId),
        url: String(p.url),
        liquidity: num(p.liquidity?.usd) ?? 0,
        volume: num(p.volume?.h24) ?? 0,
        pair: `${p.baseToken?.symbol ?? "?"} / ${p.quoteToken?.symbol ?? "?"}`,
      }))
      .sort((a, b) => b.liquidity - a.liquidity);
  });
}

export const RANGES = {
  "1H": { timeframe: "minute", aggregate: 1, limit: 60 },
  "1D": { timeframe: "minute", aggregate: 15, limit: 96 },
  "1W": { timeframe: "hour", aggregate: 1, limit: 168 },
  "1M": { timeframe: "hour", aggregate: 4, limit: 180 },
  "3M": { timeframe: "day", aggregate: 1, limit: 90 },
  "1Y": { timeframe: "day", aggregate: 1, limit: 365 },
} as const;
export type Range = keyof typeof RANGES;

export function candles(mint: string, range: Range) {
  return cached(`candles:${mint}:${range}`, 60000, async () => {
    const r = RANGES[range];
    const list = await pools(mint).catch(() => [] as Pool[]);
    const map = new Map<number, Candle>();
    try {
      const interval = `${r.aggregate}_${r.timeframe.toUpperCase()}`;
      const params = new URLSearchParams({
        interval, to: String(Date.now()), candles: String(r.limit), type: "price", quote: "usd",
      });
      const data = await external<{ candles: Candle[] }>(
        `https://datapi.jup.ag/v2/charts/${mint}?${params}`, {}, "Jupiter charts");
      for (const c of data.candles ?? []) {
        const time = c.time > 1e12 ? Math.floor(c.time / 1000) : c.time;
        if ([time, c.open, c.high, c.low, c.close].every(Number.isFinite)) {
          map.set(time, { time, open: c.open, high: c.high, low: c.low, close: c.close });
        }
      }
    } catch { /* use GeckoTerminal below */ }

    if (!map.size && list.length) {
      const pool = list[0];
      const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool.address}/ohlcv/${r.timeframe}?aggregate=${r.aggregate}&limit=${r.limit}&currency=usd&token=${mint}`;
      const data = await queued("gecko", 1100, () => external<Raw>(url, {}, "GeckoTerminal"));
      const raw: number[][] = data.data?.attributes?.ohlcv_list ?? [];
      for (const c of raw) {
        if (c.slice(0, 5).every(Number.isFinite)) map.set(c[0], { time: c[0], open: c[1], high: c[2], low: c[3], close: c[4] });
      }
    }
    return { candles: [...map.values()].sort((a, b) => a.time - b.time), pools: list.slice(0, 8) };
  });
}

export async function marketTrades(mint: string) {
  return cached("trades:" + mint, 60000, async () => {
    const list = await pools(mint);
    if (!list.length) return [];
    const data = await queued("gecko", 1100, () =>
      external<Raw>(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${list[0].address}/trades`, {}, "GeckoTerminal"));
    return (data.data ?? []).slice(0, 30).map((d: Raw) => {
      const a = d.attributes;
      return {
        signature: String(a.tx_hash),
        time: String(a.block_timestamp),
        wallet: String(a.tx_from_address),
        side: a.to_token_address === mint ? "buy" : a.from_token_address === mint ? "sell" : String(a.kind),
        usd: num(a.volume_in_usd),
        price: num(a.to_token_address === mint ? a.price_to_in_usd : a.price_from_in_usd),
      };
    });
  });
}

const historicalFailures = new Map<number, number>();

export async function historicalSol(time: number): Promise<number | null> {
  const { historicalToken } = await import("./history");
  const hourly = await historicalToken(SOL, time, false);
  if (hourly != null) return hourly;
  const day = Math.floor(time / 86400) * 86400;
  if ((historicalFailures.get(day) ?? 0) > Date.now()) return null;
  try {
    const prices = await cached("sol-history:" + day, 24 * 3600000, async () => {
      const headers: Record<string, string> = process.env.COINGECKO_API_KEY ? { "x-cg-demo-api-key": process.env.COINGECKO_API_KEY } : {};
      const data = await queued("coingecko", 1500, () => external<{ prices: [number, number][] }>(
        `https://api.coingecko.com/api/v3/coins/solana/market_chart/range?vs_currency=usd&from=${day}&to=${day + 86400}`,
        { headers }, "CoinGecko"));
      return data.prices;
    });
    if (!prices.length) return null;
    return prices.reduce((best, p) => Math.abs(p[0] / 1000 - time) < Math.abs(best[0] / 1000 - time) ? p : best)[1];
  } catch {
    historicalFailures.set(day, Date.now() + 60000);
    return null;
  }
}

export async function historicalValue(mint: string, quantity: number, time: number): Promise<{ value: number; source: "stablecoin" | "historical" } | null> {
  if (STABLES.has(mint)) return { value: Math.abs(quantity), source: "stablecoin" };
  if (mint === SOL) {
    const p = await historicalSol(time);
    return p == null ? null : { value: Math.abs(quantity) * p, source: "historical" };
  }
  const { historicalToken } = await import("./history");
  const p = await historicalToken(mint, time);
  return p == null ? null : { value: Math.abs(quantity) * p, source: "historical" };
}
