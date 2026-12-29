import {
  AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM, USDC } from "./types";

const ASSOCIATED_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const MAX_PRIORITY_LAMPORTS = 100_000;
const MAX_COMPUTE_UNITS = 1_400_000;
export const MAX_TRANSACTION_BYTES = 1232;
/** Rent for a standard token account, paid once when the account is created. */
export const TOKEN_ACCOUNT_RENT_SOL = 0.00203928;

interface JupiterInstruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

/** The parts of Jupiter's /swap/v2/build response that Tare uses. */
export interface JupiterBuild {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct?: string;
  routePlan?: { swapInfo?: { label?: string } }[];
  computeBudgetInstructions?: JupiterInstruction[];
  setupInstructions?: JupiterInstruction[];
  swapInstruction: JupiterInstruction;
  cleanupInstruction?: JupiterInstruction | null;
  otherInstructions?: JupiterInstruction[];
  addressesByLookupTableAddress?: Record<string, string[]> | null;
}

/** Rounds down, so users never pay more than the stated rate. */
export function feeFor(amount: bigint, bps: number): bigint {
  return amount * BigInt(bps) / 10000n;
}

export function associatedAccount(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), mint.toBuffer()], new PublicKey(ASSOCIATED_PROGRAM))[0];
}

/** Opens a token account, or does nothing if it is already open. */
export function openTokenAccount(payer: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: new PublicKey(ASSOCIATED_PROGRAM),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedAccount(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

export function transferUsdc(owner: PublicKey, destination: PublicKey, amount: bigint) {
  const mint = new PublicKey(USDC);
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = 6;
  return new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM),
    keys: [
      { pubkey: associatedAccount(owner, mint), isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: associatedAccount(destination, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

function instruction(i: JupiterInstruction) {
  return new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map(a => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(i.data, "base64"),
  });
}

function suggestedUnitPrice(build: JupiterBuild): bigint {
  for (const i of build.computeBudgetInstructions ?? []) {
    const data = Buffer.from(i.data, "base64");
    if (i.programId === COMPUTE_BUDGET_PROGRAM && data[0] === 3 && data.length === 9) return data.readBigUInt64LE(1);
  }
  return 0n;
}

export interface TareFee { wallet: string; amount: bigint; openAccount: boolean }

/**
 * Combines Jupiter's swap and Tare's fee in one transaction, so the fee is only paid if the swap succeeds.
 * Buys pay the fee from the USDC being spent. Sales pay it from the USDC received.
 */
export function assembleSwap({ build, wallet, side, fee, blockhash, unitsConsumed }: {
  build: JupiterBuild; wallet: string; side: "buy" | "sell"; fee: TareFee | null; blockhash: string; unitsConsumed?: number;
}): VersionedTransaction {
  const owner = new PublicKey(wallet);
  const units = unitsConsumed ? Math.min(MAX_COMPUTE_UNITS, Math.ceil(unitsConsumed * 1.25) + 10_000) : MAX_COMPUTE_UNITS;
  const highestPrice = BigInt(Math.floor(MAX_PRIORITY_LAMPORTS * 1e6 / units));
  const suggested = suggestedUnitPrice(build);
  const feeInstructions = fee && fee.amount > 0n ? [
    ...(fee.openAccount ? [openTokenAccount(owner, new PublicKey(fee.wallet), new PublicKey(USDC))] : []),
    transferUsdc(owner, new PublicKey(fee.wallet), fee.amount),
  ] : [];
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: suggested < highestPrice ? suggested : highestPrice }),
    ...(side === "buy" ? feeInstructions : []),
    ...(build.setupInstructions ?? []).map(instruction),
    instruction(build.swapInstruction),
    ...(build.cleanupInstruction ? [instruction(build.cleanupInstruction)] : []),
    ...(build.otherInstructions ?? []).map(instruction),
    ...(side === "sell" ? feeInstructions : []),
  ];
  const tables = Object.entries(build.addressesByLookupTableAddress ?? {}).map(([key, addresses]) => new AddressLookupTableAccount({
    key: new PublicKey(key),
    state: { deactivationSlot: 18446744073709551615n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: addresses.map(a => new PublicKey(a)) },
  }));
  return new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions }).compileToV0Message(tables));
}
