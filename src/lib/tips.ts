import { SOL, type Change } from "./types";

// Larger amounts could be part of the trade itself, so they are left for the user to review.
const MAX_TIP_SOL = 0.01;

// Many swaps between two tokens also send a small SOL tip or deposit, which is a cost of the trade.
export function separateTip(changes: Change[]): { changes: Change[]; tip: number } {
  const sol = changes.find(c => c.mint === SOL);
  const tokens = changes.filter(c => c.mint !== SOL);
  if (!sol || sol.amount >= 0 || -sol.amount > MAX_TIP_SOL || tokens.length !== 2 || tokens[0].amount * tokens[1].amount >= 0) {
    return { changes, tip: 0 };
  }
  return { changes: tokens, tip: -sol.amount };
}
