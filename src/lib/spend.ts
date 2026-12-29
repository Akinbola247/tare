export interface CardFee { topup_fee_percent: number; topup_fixed_fee_usd: number }

/** What is left of a balance after keeping back estimated tax that has not been set aside yet. */
export function safeToSpend(balance: number, stillToSetAside: number): number {
  return Math.max(0, balance - Math.max(0, stillToSetAside));
}

export function cardTotal(load: number, fee: CardFee, issue: number): number {
  return load + issue + load * fee.topup_fee_percent / 100 + fee.topup_fixed_fee_usd;
}

/** The most that can be loaded, in whole cents, while the total including fees stays within the budget. */
export function largestLoad(budget: number, fee: CardFee, issue: number, max = 10000): number {
  const load = (budget - issue - fee.topup_fixed_fee_usd) / (1 + fee.topup_fee_percent / 100);
  return Math.max(0, Math.min(max, Math.floor(load * 100 + 1e-7) / 100));
}
