import "server-only";
import { randomUUID } from "node:crypto";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { z } from "zod";
import { db } from "./db";
import { saveReserveStatus, trackedReserves } from "./reserve-tracking";
import { getChainTransaction, rpc, type Cluster } from "./chain";
import { HttpError } from "./http";
import { tradingEnabled } from "./trading";
import { encode58, isAddress, toRaw } from "../format";
import { SOL, TOKEN_PROGRAM, USDC } from "../types";

export const reserveSchema = z.object({
  cluster: z.enum(["mainnet", "devnet"]),
  destination: z.string().refine(isAddress, "Enter a valid destination wallet."),
  asset: z.enum(["SOL", "USDC"]),
  amount: z.string().max(40),
});

function associated(owner: PublicKey, mint: PublicKey) {
  const token = new PublicKey(TOKEN_PROGRAM);
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), token.toBuffer(), mint.toBuffer()],
    new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
  )[0];
}

interface ReserveRequest {
  cluster: Cluster;
  destination: string;
  asset: "SOL" | "USDC";
  amount: string;
  message: string;
}

export async function reserveInfo(wallet: string, cluster: Cluster) {
  if (cluster === "devnet") {
    const { reconcileDevnet } = await import("./devnet");
    await reconcileDevnet(wallet).catch(() => 0);
  }
  const [balance, tracked] = await Promise.all([
    rpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }], cluster),
    trackedReserves(wallet, cluster),
  ]);
  return { balance: balance.value / 1e9, ...tracked };
}

export async function buildReserve(wallet: string, input: z.infer<typeof reserveSchema>) {
  if (input.cluster === "mainnet" && !tradingEnabled()) throw new HttpError(403, "Mainnet transfers are disabled in this staging environment.");
  if (input.destination === wallet) throw new HttpError(400, "Choose a separate wallet for your tax reserve.");
  if (input.cluster === "devnet" && input.asset === "USDC") {
    const { buildDevnetReserve } = await import("./devnet");
    return buildDevnetReserve(wallet, input.destination, input.amount);
  }
  let raw: bigint;
  try { raw = BigInt(toRaw(input.amount, input.asset === "SOL" ? 9 : 6)); }
  catch (e) { throw new HttpError(400, (e as Error).message); }

  const owner = new PublicKey(wallet), destination = new PublicKey(input.destination);
  const latest = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    "getLatestBlockhash", [{ commitment: "confirmed" }], input.cluster);
  const tx = new Transaction({ feePayer: owner, blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight });

  if (input.asset === "SOL") {
    const balance = await rpc<{ value: number }>("getBalance", [wallet], input.cluster);
    if (BigInt(balance.value) < raw + 5000n) throw new HttpError(400, "Your wallet does not have enough SOL for this transfer and its fee.");
    tx.add(SystemProgram.transfer({ fromPubkey: owner, toPubkey: destination, lamports: raw }));
  } else {
    const mint = new PublicKey(USDC), program = new PublicKey(TOKEN_PROGRAM);
    const source = associated(owner, mint), target = associated(destination, mint);
    const balance = await rpc<{ value: { amount: string } }>("getTokenAccountBalance", [source.toBase58()]).catch(() => null);
    if (!balance || BigInt(balance.value.amount) < raw) throw new HttpError(400, "Your wallet does not have enough USDC.");
    tx.add(new TransactionInstruction({
      programId: new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        { pubkey: target, isSigner: false, isWritable: true },
        { pubkey: destination, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: program, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([1]),
    }));
    const data = Buffer.alloc(10);
    data[0] = 12;
    data.writeBigUInt64LE(raw, 1);
    data[9] = 6;
    tx.add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: source, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: target, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
      ],
      data,
    }));
  }
  const id = randomUUID();
  const stored: ReserveRequest = { ...input, message: tx.serializeMessage().toString("base64") };
  db().prepare("INSERT INTO reserve_requests(id,wallet,data,created) VALUES(?,?,?,?)").run(id, wallet, JSON.stringify(stored), Date.now());
  return { id, transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") };
}

export async function submitReserve(wallet: string, id: string, signed: string) {
  const devnetOrder = db().prepare("SELECT id FROM devnet_orders WHERE id=? AND wallet=?").get(id, wallet);
  if (devnetOrder) {
    const { submitDevnet } = await import("./devnet");
    const result = await submitDevnet(id, signed, wallet, "reserve");
    return { signature: result.signature, ...(result.error ? { warning: result.error } : {}) };
  }
  const row = db().prepare("SELECT data,created FROM reserve_requests WHERE id=? AND wallet=?").get(id, wallet) as
    { data: string; created: number } | undefined;
  if (!row) throw new HttpError(404, "Reserve transfer not found.");
  if (Date.now() - row.created > 120000) throw new HttpError(409, "Reserve transfer expired. Please try again.");
  const data: ReserveRequest = JSON.parse(row.data);
  if (data.cluster === "mainnet" && !tradingEnabled()) throw new HttpError(403, "Mainnet transfers are disabled.");
  let tx: Transaction;
  try { tx = Transaction.from(Buffer.from(signed, "base64")); }
  catch { throw new HttpError(400, "Invalid transaction."); }
  if (tx.serializeMessage().toString("base64") !== data.message || !tx.signature || !tx.verifySignatures()) {
    throw new HttpError(400, "The signed transfer does not match the requested transfer.");
  }
  const signature = encode58(tx.signature);
  const existing = db().prepare("SELECT signature FROM reserves WHERE signature=?").get(signature);
  if (existing) return { signature };
  db().prepare("INSERT INTO reserves(signature,wallet,cluster,destination,asset,amount,created) VALUES(?,?,?,?,?,?,?)")
    .run(signature, wallet, data.cluster, data.destination, data.asset === "SOL" ? SOL : USDC, data.amount, Date.now());
  try {
    await rpc("sendTransaction", [signed, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }], data.cluster);
  } catch (error) {
    // Keep the signature so the user can check whether the network received it.
    return { signature, warning: error instanceof Error ? error.message : "Could not confirm submission." };
  }
  return { signature };
}

export async function reserveStatus(wallet: string, signature: string) {
  const row = db().prepare("SELECT cluster FROM reserves WHERE signature=? AND wallet=?").get(signature, wallet) as { cluster: Cluster } | undefined;
  if (!row) throw new HttpError(404, "Reserve transfer not found.");
  if (row.cluster === "devnet") {
    const { devnetReserveStatus } = await import("./devnet");
    const status = await devnetReserveStatus(wallet, signature);
    if (status) {
      saveReserveStatus(wallet, signature, status.status);
      return status;
    }
  }
  const tx = await getChainTransaction(signature, row.cluster);
  if (tx && row.cluster === "devnet") {
    const { reconcileDevnet } = await import("./devnet");
    await reconcileDevnet(wallet);
  }
  const status = !tx ? "pending" : tx.meta.err ? "failed" : "confirmed";
  saveReserveStatus(wallet, signature, status);
  if (status === "confirmed" && row.cluster === "mainnet") {
    db().prepare("INSERT OR IGNORE INTO annotations(wallet,signature,data) VALUES(?,?,?)")
      .run(wallet, signature, JSON.stringify({ label: "own" }));
  }
  return { status };
}

export async function devnetAirdrop(wallet: string) {
  const signature = await rpc<string>("requestAirdrop", [wallet, 1_000_000_000, { commitment: "confirmed" }], "devnet");
  return { signature };
}
