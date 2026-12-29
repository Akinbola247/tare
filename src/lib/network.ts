export type Network = "devnet" | "mainnet";
export const NETWORK_COOKIE = "tare-network";

export function isNetwork(value: unknown): value is Network {
  return value === "devnet" || value === "mainnet";
}
