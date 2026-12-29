export const SOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const STABLES = new Set([USDC, USDT]);
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface Token {
  mint: string;
  name: string;
  symbol: string;
  icon: string | null;
  decimals: number;
  price: number | null;
  change: number | null;
  liquidity: number | null;
  volume: number | null;
  marketCap: number | null;
  holders: number | null;
  verified: boolean;
  tags: string[];
  organicScore: number | null;
  mintAuthorityDisabled: boolean | null;
  freezeAuthorityDisabled: boolean | null;
  topHoldersPercentage: number | null;
  referenceMint?: string;
  devnetMint?: string | null;
}

export interface Holding {
  mint: string;
  raw: string;
  amount: number;
  decimals: number;
  token: Token | null;
  value: number | null;
}

export interface Change {
  mint: string;
  amount: number;
  valueUsd?: number;
}

export interface ChainEvent {
  signature: string;
  slot: number;
  time: number;
  kind: "swap" | "incoming" | "outgoing" | "failed" | "other";
  changes: Change[];
  feeSol: number;
  feeUsd: number | null;
  valueUsd: number | null;
  valueSource: "stablecoin" | "historical" | "execution" | "manual" | null;
  valuationAttemptedAt?: number;
}

export type TransferLabel = "own" | "payment" | "gift" | "airdrop";

export interface Annotation {
  label?: TransferLabel;
  valueUsd?: number;
  acquired?: number;
}

export type Term = "short" | "long" | "unknown";

export interface Disposal {
  mint: string;
  quantity: number;
  acquired: number | null;
  basis: number | null;
  proceeds: number | null;
  gain: number | null;
  term: Term;
}

export interface LedgerRow extends ChainEvent {
  label?: TransferLabel;
  acquired?: number;
  basis: number | null;
  gain: number | null;
  incomplete: boolean;
  disposals?: Disposal[];
}

export interface PositionLot {
  quantity: number;
  cost: number | null;
  acquired?: number | null;
}

export interface Position {
  mint: string;
  quantity: number;
  cost: number;
  unknownQuantity: number;
  fifo?: PositionLot[];
  lots?: PositionLot[];
}

export interface YearSummary {
  gain: number;
  sales: number;
  fees: number;
  income: number;
  incomplete: number;
  shortGain?: number;
  longGain?: number;
  unknownGain?: number;
  positiveGains?: number;
}

export interface Ledger {
  rows: LedgerRow[];
  positions: Record<string, Position>;
  years: Record<string, YearSummary>;
}

export type Country = "custom" | "US" | "NG" | "GB" | "DE" | "CA" | "AU" | "IN" | "AE";

export interface Settings {
  taxRate: number | null;
  method: "average" | "fifo";
  country?: Country;
  longTermRate?: number | null;
}

export interface Quote {
  id: string;
  provider: "jupiter" | "vibed" | "devnet";
  mint: string;
  side: "buy" | "sell";
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  minAmountOut: string;
  input: number;
  output: number;
  minimumOutput: number;
  inputUsd: number;
  outputUsd: number;
  priceImpact: number | null;
  networkFeeUsd: number | null;
  tareFeeUsd?: number;
  /** Missing for Vibed trades, whose fee covers both Tare and Vibed. */
  tareFeeBps?: number;
  /** One-time cost, included in networkFeeUsd, when this trade opens Tare's fee account. */
  accountSetupUsd?: number;
  route: string[];
  slippageBps: number;
  expiresAt: number;
  wallet: string | null;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SessionInfo {
  network?: "devnet" | "mainnet";
  wallet: string | null;
  tradingEnabled: boolean;
  vibedTrading: boolean;
  cards: { mainnet: boolean; devnet: boolean };
  supportEmail: string | null;
}
