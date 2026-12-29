import "server-only";
import { PublicKey } from "@solana/web3.js";
import { rpc, type Cluster } from "./chain";
import { db } from "./db";
import { getToken } from "./market";
import { countUsage } from "./usage";
import { SOL, TOKEN_PROGRAM } from "../types";

export interface ReserveTransfer {
  signature: string;
  destination: string;
  asset: string;
  amount: string;
  created: number;
  cluster: string;
  status?: "confirmed" | "pending" | "failed";
  valueUsd?: number | null;
}

export function saveReserveStatus(wallet: string, signature: string, status: string) {
  if (status !== "confirmed" && status !== "failed") return;
  const previous = db().prepare(`SELECT r.cluster, t.status FROM reserves r
    LEFT JOIN reserve_tracking t ON t.signature=r.signature WHERE r.signature=?`).get(signature) as
    { cluster: string; status: string | null } | undefined;
  db().prepare(`INSERT INTO reserve_tracking(signature,wallet,status,value_usd) VALUES(?,?,?,NULL)
    ON CONFLICT(signature) DO UPDATE SET status=excluded.status`).run(signature, wallet, status);
  if (previous && status === "confirmed" && previous.status !== "confirmed") void countUsage("reserve_confirmed", previous.cluster);
}

function associated(owner: string, mint: string) {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
  )[0].toBase58();
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function trackedReserves(wallet: string, cluster: Cluster) {
  const transfers = db().prepare(`SELECT r.*, t.status FROM reserves r
    LEFT JOIN reserve_tracking t ON t.signature=r.signature
    WHERE r.wallet=? AND r.cluster=? ORDER BY r.created DESC`).all(wallet, cluster) as unknown as ReserveTransfer[];
  const warnings: string[] = [];
  const unknown = transfers.filter(t => t.status !== "confirmed" && t.status !== "failed");

  for (let i = 0; i < unknown.length; i += 256) {
    const group = unknown.slice(i, i + 256);
    try {
      const result = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(
        "getSignatureStatuses", [group.map(t => t.signature), { searchTransactionHistory: true }], cluster);
      group.forEach((t, index) => {
        const s = result.value[index];
        if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized" || s.err)) {
          t.status = s.err ? "failed" : "confirmed";
        } else if (!s && Date.now() - t.created > 10 * 60000) {
          t.status = "failed";
        } else t.status = "pending";
        saveReserveStatus(wallet, t.signature, t.status);
      });
    } catch {
      for (const t of group) t.status = "pending";
      warnings.push("Some reserve transfers could not be checked. Refresh to try again.");
    }
  }

  const confirmed = transfers.filter(t => t.status === "confirmed");
  let solPrice: number | null = null;
  if (confirmed.some(t => t.asset === SOL)) {
    solPrice = (await getToken(SOL).catch(() => null))?.price ?? null;
    if (solPrice == null) warnings.push("The current SOL price is unavailable, so SOL reserves could not be valued.");
  }

  const groups = new Map<string, { destination: string; asset: string; amount: number }>();
  for (const t of confirmed) {
    const key = t.destination + ":" + t.asset;
    const g = groups.get(key) ?? { destination: t.destination, asset: t.asset, amount: 0 };
    g.amount += Number(t.amount);
    groups.set(key, g);
  }
  const list = [...groups.values()];
  let reservedUsd = 0;
  for (let i = 0; i < list.length; i += 100) {
    const group = list.slice(i, i + 100);
    let accounts: (any | null)[] | null = null;
    try {
      const keys = group.map(g => g.asset === SOL ? g.destination : associated(g.destination, g.asset));
      const result = await rpc<{ value: (any | null)[] }>("getMultipleAccounts", [keys, { encoding: "jsonParsed", commitment: "confirmed" }], cluster);
      accounts = result.value;
    } catch {
      warnings.push("Current reserve wallet balances are unavailable. The reserve shown is based on confirmed transfers.");
    }
    group.forEach((g, index) => {
      let held = g.amount;
      if (accounts) {
        const account = accounts[index];
        let actual = 0;
        if (account) {
          if (g.asset === SOL) actual = Number(account.lamports) / 1e9;
          else actual = Number(account.data?.parsed?.info?.tokenAmount?.uiAmountString ?? 0);
        }
        held = Math.min(g.amount, actual);
      }
      if (g.asset === SOL) reservedUsd += solPrice == null ? 0 : held * solPrice;
      else reservedUsd += held;
    });
  }

  for (const t of transfers) {
    t.valueUsd = t.asset === SOL ? (solPrice == null ? null : Number(t.amount) * solPrice) : Number(t.amount);
  }
  const payments = db().prepare("SELECT year,amount FROM tax_payments WHERE wallet=? AND cluster=?").all(wallet, cluster) as
    { year: string; amount: number }[];
  return {
    transfers: transfers.slice(0, 50),
    reservedUsd,
    pendingUsd: transfers.filter(t => t.status === "pending").reduce((s, t) => s + (t.valueUsd ?? 0), 0),
    payments: Object.fromEntries(payments.map(p => [p.year, p.amount])) as Record<string, number>,
    destination: transfers.find(t => t.status !== "failed")?.destination ?? null,
    warnings: [...new Set(warnings)],
  };
}
