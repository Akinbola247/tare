import { buildLedger } from "./accounting";
import { annualTaxes } from "./tax";
import { SOL, USDC, type Annotation, type Change, type ChainEvent } from "./types";

// Made-up trades that show a finished review without using anyone's real wallet.
export const EXAMPLE_WALLET = "example";
export const EXAMPLE_RATES = { country: "US" as const, taxRate: 24, longTermRate: 15, method: "fifo" as const };

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const JTO = "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL";

const trades: [day: string, usdc: number, mint: string, amount: number][] = [
  ["2025-04-02", -2400, SOL, 20],
  ["2026-02-11", -800, JUP, 4000],
  ["2026-03-18", -900, WIF, 1500],
  ["2026-05-06", 1340, JUP, -4000],
  ["2026-06-22", 3880.5, SOL, -19.9],
  ["2026-07-09", 610, WIF, -1500],
  ["2026-08-14", -1200, BONK, 60_000_000],
  ["2026-10-03", 1050, BONK, -30_000_000],
];

function event(day: string, kind: ChainEvent["kind"], changes: Change[], valueUsd: number, source: ChainEvent["valueSource"]): ChainEvent {
  const time = Date.parse(day + "T12:00:00Z") / 1000;
  return { signature: "example-" + day, slot: time, time, kind, changes, feeSol: 0.0005, feeUsd: 0.08, valueUsd, valueSource: source };
}

export const exampleEvents: ChainEvent[] = [
  event("2025-03-10", "incoming", [{ mint: USDC, amount: 6000 }], 6000, "stablecoin"),
  ...trades.map(([day, usdc, mint, amount]) => event(day, "swap", [{ mint, amount }, { mint: USDC, amount: usdc }], Math.abs(usdc), "stablecoin")),
  event("2026-11-12", "incoming", [{ mint: JTO, amount: 120 }], 168, "historical"),
];

export const exampleAnnotations: Record<string, Annotation> = { "example-2025-03-10": { label: "own" } };
export const exampleTokens = [[SOL, "SOL"], [USDC, "USDC"], [JUP, "JUP"], [WIF, "WIF"], [BONK, "BONK"], [JTO, "JTO"]]
  .map(([mint, symbol]) => ({ mint, symbol }));
export const exampleBalance = exampleEvents.reduce((sum, e) => sum + (e.changes.find(c => c.mint === USDC)?.amount ?? 0), 0);
export const exampleTax = annualTaxes(buildLedger(exampleEvents, exampleAnnotations, EXAMPLE_RATES).years, EXAMPLE_RATES)!["2026"].tax;
