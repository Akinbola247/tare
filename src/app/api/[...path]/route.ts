import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { body, address, handle, HttpError, invalidate, json, rateLimit } from "@/lib/server/http";
import { createChallenge, currentWallet, requireWallet, signIn, signOut } from "@/lib/server/auth";
import { CATEGORIES, candles, getToken, getTokens, markets, marketTrades, RANGES, type Range } from "@/lib/server/market";
import { holdings, publicActivity, syncState, syncWallet } from "@/lib/server/chain";
import { db, getAnnotations, getEvents, getSettings, saveSettings, transaction } from "@/lib/server/db";
import { buildLedger } from "@/lib/accounting";
import { buildTrade, createQuote, quoteSchema, submitTrade, tradeStatus, tradingEnabled } from "@/lib/server/trading";
import { cardAction, cardNetworks, cardPaymentSchema, createCardPayment, listCards, pricing, sandboxPay } from "@/lib/server/cards";
import { buildReserve, reserveInfo, reserveSchema, reserveStatus, submitReserve } from "@/lib/server/reserves";
import { ledgerCsv } from "@/lib/export";
import { countryOf, normalizeSettings, taxYear } from "@/lib/tax";
import { copyPublicReview, deletePublicReview, publicReview } from "@/lib/server/public-review";
import { network, requestNetwork, withNetwork } from "@/lib/server/network";
import {
  buildDevnetTrade, claimDevnet, devnetActivity, devnetCashMint, devnetHoldings, devnetMarketTrades,
  devnetQuote, devnetQuoteSchema, devnetSyncState, devnetToken, devnetTokens, devnetTradeStatus,
  findDevnetMint, reconcileDevnet, submitDevnet,
} from "@/lib/server/devnet";
import { countUsage } from "@/lib/server/usage";
import { REVIEW_EVENTS } from "@/lib/usage";
import { SOL, STABLES } from "@/lib/types";
import { demoAction, demoActionSchema, startDemo } from "@/lib/server/demo";
import { cardNotifications, processWebhook } from "@/lib/server/webhooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

function ledger(wallet: string) {
  const settings = getSettings(wallet);
  const annotations = getAnnotations(wallet);
  const known = db().prepare(`SELECT r.signature FROM reserves r
    LEFT JOIN reserve_tracking t ON t.signature=r.signature
    WHERE r.wallet=? AND r.cluster=? AND COALESCE(t.status,'')!='failed'`)
    .all(wallet, network()) as { signature: string }[];
  for (const r of known) {
    if (!annotations[r.signature]?.label) annotations[r.signature] = { ...annotations[r.signature], label: "own" };
  }
  if (network() === "devnet") {
    const cash = devnetCashMint();
    const stables = new Set([...STABLES, ...(cash ? [cash] : [])]);
    return { settings, ...buildLedger(getEvents(wallet), annotations, settings, stables), sync: devnetSyncState(wallet) };
  }
  return { settings, ...buildLedger(getEvents(wallet), annotations, settings), sync: syncState(wallet) };
}

async function ledgerTokens(mints: string[]) {
  if (network() !== "devnet") return getTokens(mints);
  const tokens = await devnetTokens(mints);
  if (mints.includes(SOL)) {
    const sol = await getToken(SOL).catch(() => null);
    if (sol) tokens.push({ ...sol, name: "Solana (devnet)" });
  }
  return tokens;
}

async function route(req: Request, context: Context): Promise<Response> {
  const { path: parts } = await context.params;
  const path = parts.join("/");
  const url = new URL(req.url);
  const method = req.method;
  const p = url.searchParams;

  if (method === "GET") {
    rateLimit(req, "read", 300);
    switch (path) {
      case "health":
        db().prepare("SELECT 1").get();
        return json({ status: "ok" });
      case "status": {
        const { operationalStatus } = await import("@/lib/server/maintenance");
        return json(await operationalStatus());
      }
      case "session":
        return json({
          wallet: await currentWallet(),
          network: network(),
          tradingEnabled: tradingEnabled(),
          vibedTrading: Boolean(process.env.VIBED_TERMINAL_KEY),
          cards: cardNetworks(),
          supportEmail: process.env.SUPPORT_EMAIL || null,
        });
      case "markets": {
        const category = z.enum(CATEGORIES).parse(p.get("category") || "all");
        const query = (p.get("q") || "").trim();
        if (query.length > 64) throw new HttpError(400, "Search must be 64 characters or fewer.");
        return json(await markets(category, query));
      }
      case "token":
        return json(network() === "devnet" ? await devnetToken(address(p.get("mint"))) : await getToken(address(p.get("mint"))));
      case "devnet":
        return json({ cashMint: devnetCashMint() });
      case "candles": {
        const range = p.get("range") || "1D";
        if (!(range in RANGES)) throw new HttpError(400, "Invalid chart range.");
        const mint = address(p.get("mint"));
        return json(await candles(network() === "devnet" ? findDevnetMint(mint)?.reference ?? mint : mint, range as Range));
      }
      case "trades":
        return json(network() === "devnet" ? await devnetMarketTrades(address(p.get("mint"))) : await marketTrades(address(p.get("mint"))));
      case "wallet": {
        rateLimit(req, "wallet", 40);
        return json(network() === "devnet" ? await devnetHoldings(address(p.get("address"))) : await holdings(address(p.get("address"))));
      }
      case "wallet/activity": {
        rateLimit(req, "activity", 40);
        const wallet = address(p.get("address"));
        return json(network() === "devnet" ? await devnetActivity(wallet) : await publicActivity(wallet));
      }
      case "ledger": {
        const wallet = await requireWallet();
        const data = ledger(wallet);
        const mints = [...new Set(data.rows.flatMap(r => r.changes.map(c => c.mint)))];
        let tokens: Awaited<ReturnType<typeof getTokens>> = [];
        try { tokens = await ledgerTokens(mints); } catch { /* records remain available without metadata */ }
        return json({ ...data, tokens });
      }
      case "export": {
        const wallet = await requireWallet();
        const data = ledger(wallet);
        const year = p.get("year");
        const kind = p.get("kind");
        const query = (p.get("q") || "").toLowerCase();
        const mints = [...new Set(data.rows.flatMap(r => r.changes.map(c => c.mint)))];
        const tokens = await ledgerTokens(mints).catch(() => []);
        const symbols = new Map(tokens.map(t => [t.mint, t.symbol]));
        const rows = data.rows.filter(r =>
          (!year || year === "all" || taxYear(r.time, countryOf(data.settings)) === year) &&
          (!kind || kind === "all" || r.kind === kind) &&
          (p.get("review") !== "1" || r.incomplete) &&
          (!query || [r.signature, r.kind, ...r.changes.flatMap(c => [c.mint, symbols.get(c.mint) || ""])].join(" ").toLowerCase().includes(query)));
        const csv = ledgerCsv(rows, symbols, data.settings, network());
        await countUsage("records_exported", network());
        return new Response(csv, {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="tare-${network()}-records.csv"`,
            "Cache-Control": "no-store",
          },
        });
      }
      case "watchlist": {
        const wallet = await requireWallet();
        const rows = db().prepare("SELECT mint FROM watchlist WHERE wallet=? ORDER BY created DESC").all(wallet) as { mint: string }[];
        return json({ tokens: await getTokens(rows.map(r => r.mint)) });
      }
      case "trade/status": {
        const id = z.uuid().parse(p.get("id")), wallet = await requireWallet();
        return json(network() === "devnet" ? await devnetTradeStatus(id, wallet) : await tradeStatus(id, wallet));
      }
      case "cards": {
        const wallet = await requireWallet();
        return json({ ...await listCards(wallet), notifications: cardNotifications(wallet, network() === "devnet") });
      }
      case "cards/pricing":
        return json(await pricing());
      case "reserves": {
        const cluster = z.enum(["mainnet", "devnet"]).parse(p.get("cluster") || "devnet");
        return json(await reserveInfo(await requireWallet(), cluster));
      }
      case "reserves/status":
        return json(await reserveStatus(await requireWallet(), p.get("signature") || ""));
    }
  }

  if (method === "POST") {
    rateLimit(req, "write", 120);
    if (path === "webhooks/vibed") return webhook(req);
    const input = await body(req);
    switch (path) {
      case "review": {
        rateLimit(req, "public-review", 60);
        const data = z.object({
          address: z.string().max(44),
          mode: z.enum(["start", "older", "read"]).default("start"),
        }).parse(input);
        if (data.mode === "start") rateLimit(req, "public-review-start", 10);
        return json(await publicReview(address(data.address), data.mode));
      }
      case "usage": {
        rateLimit(req, "usage", 30);
        await countUsage(z.object({ event: z.enum(REVIEW_EVENTS) }).parse(input).event, "mainnet");
        return json({ ok: true });
      }
      case "reserves/paid": {
        const wallet = await requireWallet();
        const data = z.object({
          cluster: z.enum(["mainnet", "devnet"]),
          year: z.string().regex(/^\d{4}$/),
          amount: z.number().min(0).max(1e12),
        }).parse(input);
        if (data.cluster !== network()) throw new HttpError(409, "The selected network changed. Try again.");
        db().prepare(`INSERT INTO tax_payments(wallet,cluster,year,amount) VALUES(?,?,?,?)
          ON CONFLICT(wallet,cluster,year) DO UPDATE SET amount=excluded.amount`)
          .run(wallet, data.cluster, data.year, data.amount);
        return json({ ok: true });
      }
      case "auth/challenge": {
        rateLimit(req, "auth", 30);
        const { wallet } = z.object({ wallet: z.string() }).parse(input);
        return json(createChallenge(address(wallet), req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host));
      }
      case "auth/verify": {
        const data = z.object({ id: z.string().max(100), signature: z.string().max(200) }).parse(input);
        return json({ wallet: await signIn(data.id, data.signature) });
      }
      case "account/delete": {
        const wallet = await requireWallet();
        z.object({ confirmation: z.literal("DELETE") }).parse(input);
        transaction(() => {
          for (const table of ["challenges", "sessions", "settings", "events", "sync_state", "sync_heads", "pending_events", "annotations", "watchlist", "orders", "card_payments", "reserves", "reserve_requests", "devnet_events", "devnet_annotations", "devnet_orders", "card_notifications", "sync_accounts", "reserve_tracking", "tax_payments"]) {
            db().prepare(`DELETE FROM ${table} WHERE wallet=?`).run(wallet);
          }
        });
        deletePublicReview(wallet);
        await signOut();
        return json({ ok: true });
      }
      case "auth/logout":
        await signOut();
        return json({ ok: true });
      case "quote":
        rateLimit(req, "quote", 60);
        if (network() === "devnet") return json(await devnetQuote(devnetQuoteSchema.parse(input), await currentWallet()));
        return json(await createQuote(quoteSchema.parse(input), await currentWallet()));
      case "trade/build": {
        const wallet = await requireWallet();
        const id = z.object({ id: z.uuid() }).parse(input).id;
        return json(network() === "devnet" ? await buildDevnetTrade(id, wallet) : await buildTrade(id, wallet));
      }
      case "trade/submit": {
        const wallet = await requireWallet();
        const data = z.object({ id: z.uuid(), transaction: z.string().max(10000) }).parse(input);
        return json(network() === "devnet" ? await submitDevnet(data.id, data.transaction, wallet, "trade") : await submitTrade(data.id, data.transaction, wallet));
      }
      case "devnet/claim": {
        const wallet = await requireWallet();
        if (network() !== "devnet") throw new HttpError(400, "Switch to devnet to get test funds.");
        rateLimit(req, "devnet-claim", 10, 60 * 60 * 1000);
        return json(await claimDevnet(wallet));
      }
      case "sync": {
        const wallet = await requireWallet();
        const { mode } = z.object({ mode: z.enum(["latest", "older"]).default("latest") }).parse(input);
        if (network() === "devnet") {
          const processed = await reconcileDevnet(wallet);
          invalidate("devnet-holdings:" + wallet);
          return json({ processed, failure: null, ...devnetSyncState(wallet), total: getEvents(wallet).length });
        }
        copyPublicReview(wallet);
        return json(await syncWallet(wallet, mode));
      }
      case "settings": {
        const wallet = await requireWallet();
        const inputSettings = z.object({
          taxRate: z.number().min(0).max(100).nullable(),
          method: z.enum(["average", "fifo"]),
          country: z.enum(["custom", "US", "NG", "GB", "DE", "CA", "AU", "IN", "AE"]).optional(),
          longTermRate: z.number().min(0).max(100).nullable().optional(),
        }).parse(input);
        if (inputSettings.country === "US" && inputSettings.longTermRate != null && ![0, 15, 20].includes(inputSettings.longTermRate)) {
          throw new HttpError(400, "Choose a US long-term capital gains rate of 0%, 15%, or 20%.");
        }
        const settings = normalizeSettings(inputSettings);
        saveSettings(wallet, settings);
        return json(settings);
      }
      case "annotate": {
        const wallet = await requireWallet();
        const data = z.object({
          signature: z.string().max(100),
          label: z.enum(["own", "payment", "gift", "airdrop"]).optional(),
          valueUsd: z.number().min(0).max(1e12).nullable().optional(),
          acquired: z.number().int().min(0).nullable().optional(),
        }).parse(input);
        const devnet = network() === "devnet";
        const exists = db().prepare(`SELECT 1 FROM ${devnet ? "devnet_events" : "events"} WHERE wallet=? AND signature=?`).get(wallet, data.signature);
        if (!exists) throw new HttpError(404, "Transaction not found.");
        const previous = getAnnotations(wallet)[data.signature] ?? {};
        const next = { ...previous };
        if (data.label !== undefined) next.label = data.label;
        if (data.valueUsd === null) delete next.valueUsd;
        else if (data.valueUsd !== undefined) next.valueUsd = data.valueUsd;
        if (data.acquired === null) delete next.acquired;
        else if (data.acquired !== undefined) {
          const event = getEvents(wallet).find(e => e.signature === data.signature);
          if (!event || event.kind !== "incoming") throw new HttpError(400, "An original acquisition date can only be set for received assets.");
          if (data.acquired > event.time) throw new HttpError(400, "The acquisition date cannot be after the date you received the assets.");
          next.acquired = data.acquired;
        }
        db().prepare(`INSERT INTO ${devnet ? "devnet_annotations" : "annotations"}(wallet,signature,data) VALUES(?,?,?) ON CONFLICT(wallet,signature) DO UPDATE SET data=excluded.data`)
          .run(wallet, data.signature, JSON.stringify(next));
        return json({ ok: true });
      }
      case "watchlist": {
        const wallet = await requireWallet();
        const data = z.object({ mint: z.string(), saved: z.boolean() }).parse(input);
        const mint = address(data.mint);
        if (data.saved) {
          await getToken(mint);
          db().prepare("INSERT OR IGNORE INTO watchlist(wallet,mint,created) VALUES(?,?,?)").run(wallet, mint, Date.now());
        } else db().prepare("DELETE FROM watchlist WHERE wallet=? AND mint=?").run(wallet, mint);
        return json({ ok: true });
      }
      case "cards/payment": {
        const wallet = await requireWallet();
        return json(await createCardPayment(wallet, cardPaymentSchema.parse(input)));
      }
      case "demo/card": {
        rateLimit(req, "demo-card", 10);
        const demo = await startDemo();
        await countUsage("card_demo_started", "devnet");
        return json(demo);
      }
      case "demo/action":
        rateLimit(req, "demo-action", 40);
        return json(await demoAction(demoActionSchema.parse(input)));
      case "cards/action": {
        const wallet = await requireWallet();
        const data = z.object({
          id: z.string().max(100),
          action: z.enum(["transactions", "freeze", "unfreeze", "reveal", "codes", "wallet"]),
        }).parse(input);
        return json(await cardAction(wallet, data.id, data.action));
      }
      case "cards/sandbox-pay": {
        const wallet = await requireWallet();
        return json(await sandboxPay(wallet, z.object({ id: z.uuid() }).parse(input).id));
      }
      case "reserves/build": {
        const wallet = await requireWallet();
        const reserve = reserveSchema.parse(input);
        if (reserve.cluster !== network()) throw new HttpError(409, "The selected network changed. Review the transfer again.");
        return json(await buildReserve(wallet, reserve));
      }
      case "reserves/submit": {
        const wallet = await requireWallet();
        const data = z.object({ id: z.uuid(), transaction: z.string().max(10000) }).parse(input);
        const devnet = db().prepare("SELECT id FROM devnet_orders WHERE id=? AND wallet=?").get(data.id, wallet);
        const stored = db().prepare("SELECT data FROM reserve_requests WHERE id=? AND wallet=?").get(data.id, wallet) as { data: string } | undefined;
        const cluster = devnet ? "devnet" : stored ? JSON.parse(stored.data).cluster : null;
        if (cluster && cluster !== network()) throw new HttpError(409, "This transfer belongs to a different Solana network.");
        return json(await submitReserve(wallet, data.id, data.transaction));
      }
    }
  }
  throw new HttpError(404, "Endpoint not found.");
}

async function webhook(req: Request) {
  const secret = process.env.VIBED_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, "Webhook is not configured.");
  const raw = await req.text();
  if (raw.length > 100000) throw new HttpError(413, "Webhook is too large.");
  const signature = req.headers.get("x-vibed-signature") || "";
  const expected = createHmac("sha256", secret).update(raw).digest();
  const received = Buffer.from(signature, "hex");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new HttpError(401, "Invalid webhook signature.");
  let event: { id?: string | number; type?: string; data?: Record<string, unknown> } | null;
  try { event = JSON.parse(raw); } catch { throw new HttpError(400, "Invalid webhook payload."); }
  if (!event || typeof event !== "object" || !event.id || (typeof event.id !== "string" && typeof event.id !== "number")) {
    throw new HttpError(400, "Webhook ID is missing.");
  }
  // Store fixed notification messages only; card details and verification codes are never persisted.
  processWebhook({ id: event.id, type: event.type, data: event.data });
  return json({ ok: true });
}

async function dispatch(req: Request, context: Context) {
  return handle(r => withNetwork(requestNetwork(r), () => route(r, context)))(req);
}
export { dispatch as GET, dispatch as POST };
