import { exampleBalance, exampleTax } from "./example";
import { largestLoad, safeToSpend, type CardFee } from "./spend";

export interface DemoCard { last4: string | null; balance: number; frozen: boolean }
export interface DemoPurchase { id: string; merchant: string; amount: number; approved: boolean; reason: string | null }
export interface DemoResult { card: Partial<DemoCard>; purchase?: DemoPurchase }

export const DEMO_PURCHASES = {
  coffee: { merchant: "Coffee shop", amount: 5.5 },
  flight: { merchant: "Airline tickets", amount: 412 },
};

/** The most the example wallet can load without touching its tax money. */
export function demoLoad(fee: CardFee & { card_issue_usd: number }) {
  return largestLoad(safeToSpend(exampleBalance, exampleTax), fee, fee.card_issue_usd);
}
