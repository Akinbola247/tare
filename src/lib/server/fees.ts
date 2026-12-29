import "server-only";
import { PublicKey } from "@solana/web3.js";
import { isAddress } from "../format";
import { associatedAccount } from "../swap";
import { USDC } from "../types";
import { rpc } from "./chain";
import { cached } from "./http";

const MAX_FEE_BPS = 100;

/** Tare's fee on mainnet swaps, or null when no fee wallet is configured. */
export function tradingFee(): { wallet: string; bps: number } | null {
  const wallet = process.env.FEE_WALLET?.trim();
  if (!wallet) return null;
  if (!isAddress(wallet)) throw new Error("FEE_WALLET is not a valid Solana address.");
  const bps = process.env.FEE_BPS?.trim() ? Number(process.env.FEE_BPS) : 50;
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_FEE_BPS) throw new Error(`FEE_BPS must be a whole number from 0 to ${MAX_FEE_BPS}.`);
  return bps > 0 ? { wallet, bps } : null;
}

/** Whether the fee wallet can already receive USDC. If not, the next trade opens its account. */
export function feeAccountOpen(wallet: string): Promise<boolean> {
  return cached("fee-account:" + wallet, 30000, async () => {
    const account = associatedAccount(new PublicKey(wallet), new PublicKey(USDC)).toBase58();
    const result = await rpc<{ value: unknown }>("getAccountInfo", [account, { encoding: "base64", commitment: "confirmed" }]);
    return result.value != null;
  });
}
