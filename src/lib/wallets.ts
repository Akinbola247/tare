/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export interface WalletOption {
  id: string;
  name: string;
  icon?: string;
  standard?: Any;
  legacy?: Any;
}

const standardWallets = new Map<string, Any>();
let initialized = false;

export function discoverWallets(): WalletOption[] {
  if (typeof window === "undefined") return [];
  if (!initialized) {
    initialized = true;
    const api = {
      register(...wallets: Any[]) {
        for (const w of wallets) standardWallets.set(w.name, w);
        window.dispatchEvent(new Event("tare:wallets"));
        return () => { for (const w of wallets) standardWallets.delete(w.name); };
      },
    };
    window.addEventListener("wallet-standard:register-wallet", (event: Event) => {
      (event as CustomEvent).detail?.(api);
    });
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  }
  const out: WalletOption[] = [];
  for (const w of standardWallets.values()) {
    if (w.chains?.some((c: string) => c.startsWith("solana:")) &&
        w.features?.["standard:connect"] && w.features?.["solana:signMessage"] && w.features?.["solana:signTransaction"]) {
      out.push({ id: "standard:" + w.name, name: w.name, icon: w.icon, standard: w });
    }
  }
  const win = window as Any;
  const legacy = [
    ["Phantom", win.phantom?.solana || (win.solana?.isPhantom ? win.solana : null)],
    ["Solflare", win.solflare],
    ["Backpack", win.backpack?.solana || win.backpack],
    ["Coinbase Wallet", win.coinbaseSolana],
    ["Solana wallet", win.solana],
  ] as const;
  for (const [name, provider] of legacy) {
    if (!provider?.connect || !provider?.signMessage) continue;
    if (out.some(w => w.name.toLowerCase() === name.toLowerCase() || w.legacy === provider)) continue;
    if (name === "Solana wallet" && out.length) continue;
    out.push({ id: "legacy:" + name, name, legacy: provider });
  }
  return out;
}

export interface ConnectedWallet {
  address: string;
  name: string;
  signMessage(message: string): Promise<Uint8Array>;
  signTransaction(transaction: string, cluster: "mainnet" | "devnet"): Promise<string>;
  disconnect(): Promise<void>;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
export function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}

export async function connectWallet(option: WalletOption): Promise<ConnectedWallet> {
  if (option.standard) {
    const w = option.standard;
    const result = await w.features["standard:connect"].connect();
    const accounts = result?.accounts?.length ? result.accounts : w.accounts;
    const account = accounts?.find((a: Any) => !a.chains?.length || a.chains.some((c: string) => c.startsWith("solana:"))) ?? accounts?.[0];
    if (!account) throw new Error("No Solana account was selected.");
    return {
      address: account.address,
      name: w.name,
      async signMessage(message) {
        const [signed] = await w.features["solana:signMessage"].signMessage({ account, message: new TextEncoder().encode(message) });
        return signed.signature;
      },
      async signTransaction(transaction, cluster) {
        const [signed] = await w.features["solana:signTransaction"].signTransaction({
          account,
          chain: cluster === "devnet" ? "solana:devnet" : "solana:mainnet",
          transaction: fromBase64(transaction),
        });
        return toBase64(signed.signedTransaction);
      },
      async disconnect() {
        await w.features["standard:disconnect"]?.disconnect();
      },
    };
  }
  const p = option.legacy;
  const result = await p.connect();
  const key = result?.publicKey || p.publicKey;
  if (!key) throw new Error("No Solana account was selected.");
  const address = key.toBase58 ? key.toBase58() : key.toString();
  return {
    address,
    name: option.name,
    async signMessage(message) {
      const signed = await p.signMessage(new TextEncoder().encode(message), "utf8");
      return signed.signature ?? signed;
    },
    async signTransaction(transaction) {
      const current = p.publicKey?.toBase58?.();
      if (current && current !== address) throw new Error("Your wallet account changed. Sign in again with the selected account.");
      const { VersionedTransaction, Transaction } = await import("@solana/web3.js");
      const bytes = fromBase64(transaction);
      const versioned = VersionedTransaction.deserialize(bytes);
      const tx = versioned.version === "legacy" ? Transaction.from(bytes) : versioned;
      const signed = await p.signTransaction(tx);
      return toBase64(signed.serialize());
    },
    async disconnect() { await p.disconnect?.(); },
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) return String((error as Any).message);
  return "Something went wrong. Please try again.";
}
