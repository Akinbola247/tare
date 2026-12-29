import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { isNetwork, NETWORK_COOKIE, type Network } from "../network";
import { HttpError } from "./http";

const storage = new AsyncLocalStorage<Network>();

export function defaultNetwork(): Network {
  return process.env.ENABLE_MAINNET_TRADING === "true" ? "mainnet" : "devnet";
}

export function network(): Network {
  return storage.getStore() ?? "mainnet";
}

export function withNetwork<T>(value: Network, fn: () => T): T {
  return storage.run(value, fn);
}

export function requestNetwork(req: Request): Network {
  const url = new URL(req.url);
  const explicit = req.headers.get("x-tare-network") || url.searchParams.get("network");
  if (explicit) {
    if (!isNetwork(explicit)) throw new HttpError(400, "Invalid Solana network.");
    return explicit;
  }
  const cookie = req.headers.get("cookie")?.split(";").map(c => c.trim())
    .find(c => c.startsWith(NETWORK_COOKIE + "="))?.slice(NETWORK_COOKIE.length + 1);
  return isNetwork(cookie) ? cookie : defaultNetwork();
}
