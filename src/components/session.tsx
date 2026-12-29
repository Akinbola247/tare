"use client";

/* eslint-disable @next/next/no-img-element */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Wallet } from "lucide-react";
import { api, setClientNetwork, short } from "@/lib/format";
import { NETWORK_COOKIE, type Network } from "@/lib/network";
import type { Holding, Ledger, SessionInfo, Settings, Token } from "@/lib/types";
import { connectWallet, discoverWallets, errorMessage, toBase64, type ConnectedWallet, type WalletOption } from "@/lib/wallets";
import { ErrorBox, Modal, useResource } from "./ui";

export interface WalletData { wallet: string; holdings: Holding[]; warnings: string[]; updatedAt: number }
export interface SyncState { started: boolean; complete: boolean; pending: number; updatedAt: number | null }
export interface LedgerData extends Ledger { settings: Settings; sync: SyncState; tokens: Token[] }

interface Context {
  network: Network;
  setNetwork: (network: Network) => void;
  networkLocked: boolean;
  setNetworkLocked: (locked: boolean) => void;
  session: SessionInfo | null;
  sessionError: string | null;
  wallet: string | null;
  openConnect: () => void;
  signOut: () => Promise<void>;
  signTransaction: (transaction: string, cluster?: "mainnet" | "devnet") => Promise<string>;
  portfolio: ReturnType<typeof useResource<WalletData>>;
  ledger: ReturnType<typeof useResource<LedgerData>>;
  watchlist: ReturnType<typeof useResource<{ tokens: Token[] }>>;
  toggleWatch: (mint: string) => Promise<void>;
  refresh: () => void;
}
const SessionContext = createContext<Context | null>(null);

export function useSession() {
  const context = useContext(SessionContext);
  if (!context) throw new Error("Session provider is missing.");
  return context;
}

export function SessionProvider({ children, initialNetwork }: { children: ReactNode; initialNetwork: Network }) {
  const [network, updateNetwork] = useState<Network>(initialNetwork);
  if (typeof window !== "undefined") setClientNetwork(network);
  const [networkLocked, setNetworkLocked] = useState(false);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<WalletOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wallet = session?.wallet ?? null;

  useEffect(() => {
    const controller = new AbortController();
    api<SessionInfo>("session", undefined, controller.signal).then(setSession).catch(e => {
      if (!controller.signal.aborted) setSessionError(errorMessage(e));
    });
    return () => controller.abort();
  }, []);

  const portfolio = useResource<WalletData>(wallet ? `wallet?address=${wallet}&network=${network}` : null, 60000);
  const ledger = useResource<LedgerData>(wallet ? `ledger?wallet=${wallet}&network=${network}` : null);
  const watchlist = useResource<{ tokens: Token[] }>(wallet ? `watchlist?wallet=${wallet}` : null);
  const reloadPortfolio = portfolio.reload, reloadLedger = ledger.reload, reloadWatch = watchlist.reload;
  const refresh = useCallback(() => { reloadPortfolio(); reloadLedger(); }, [reloadPortfolio, reloadLedger]);

  const openConnect = useCallback(() => {
    setError(null);
    setOptions(discoverWallets());
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const update = () => setOptions(discoverWallets());
    window.addEventListener("tare:wallets", update);
    return () => window.removeEventListener("tare:wallets", update);
  }, [open]);

  async function connect(option: WalletOption) {
    setBusy(true);
    setError(null);
    try {
      const w = await connectWallet(option);
      const challenge = await api<{ id: string; message: string }>("auth/challenge", { wallet: w.address });
      const signature = await w.signMessage(challenge.message);
      await api("auth/verify", { id: challenge.id, signature: toBase64(signature) });
      setConnected(w);
      setSession(await api<SessionInfo>("session"));
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally { setBusy(false); }
  }

  async function signOut() {
    await api("auth/logout", {});
    await connected?.disconnect().catch(() => undefined);
    setConnected(null);
    setSession(await api<SessionInfo>("session"));
  }

  function setNetwork(next: Network) {
    if (next === network || networkLocked) return;
    document.cookie = `${NETWORK_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    setClientNetwork(next);
    updateNetwork(next);
  }

  async function signTransaction(transaction: string, cluster: "mainnet" | "devnet" = network) {
    if (cluster !== network) throw new Error("The selected network changed. Review the transaction again.");
    let w = connected;
    if (!w || w.address !== wallet) {
      const available = discoverWallets();
      if (!available.length) throw new Error("Install or unlock your Solana wallet to approve this transaction.");
      // Reconnect the previously used wallet when the browser session outlives the wallet connection.
      const preferred = localStorage.getItem("tare-wallet");
      const option = available.find(o => o.id === preferred) ?? available[0];
      w = await connectWallet(option);
      if (w.address !== wallet) throw new Error(`Select ${short(wallet || "")} in your wallet, or sign out and connect the other account.`);
      setConnected(w);
    }
    return w.signTransaction(transaction, cluster);
  }

  async function toggleWatch(mint: string) {
    if (!wallet) { openConnect(); return; }
    const saved = watchlist.data?.tokens.some(t => t.mint === mint) ?? false;
    await api("watchlist", { mint, saved: !saved });
    reloadWatch();
  }

  return <SessionContext.Provider value={{
    network, setNetwork, networkLocked, setNetworkLocked, session, sessionError, wallet, openConnect, signOut, signTransaction,
    portfolio, ledger, watchlist, toggleWatch, refresh,
  }}>
    {children}
    {open && <Modal title="Connect your wallet" onClose={() => { if (!busy) setOpen(false); }}>
      <p className="muted">Sign a message to verify that you own your wallet. Signing in does not move any funds.</p>
      <div className="stack">
        {options.map(o => <button type="button" className="wallet-option" key={o.id} disabled={busy}
          onClick={() => { localStorage.setItem("tare-wallet", o.id); void connect(o); }}>
          {o.icon ? <img src={o.icon} alt="" width={30} height={30} /> : <Wallet size={24} />}
          <span>{o.name}</span>
        </button>)}
        {!options.length && <>
          <p>No Solana wallet was detected in this browser.</p>
          <a className="btn" href={`https://phantom.com/ul/browse/${encodeURIComponent(window.location.href)}?ref=${encodeURIComponent(window.location.origin)}`}>Open in Phantom</a>
          <a className="btn secondary" href={`https://solflare.com/ul/v1/browse/${encodeURIComponent(window.location.href)}?ref=${encodeURIComponent(window.location.origin)}`}>Open in Solflare</a>
          <a className="btn secondary" href="https://phantom.com/download" target="_blank" rel="noreferrer">Get Phantom</a>
          <a className="btn secondary" href="https://solflare.com/download" target="_blank" rel="noreferrer">Get Solflare</a>
          <a className="btn secondary" href="https://backpack.app/download" target="_blank" rel="noreferrer">Get Backpack</a>
        </>}
        {busy && <p role="status">Approve the request in your wallet…</p>}
        <ErrorBox error={error} />
      </div>
    </Modal>}
  </SessionContext.Provider>;
}

export function ConnectPrompt({ title = "Connect your wallet", text = "Sign in with your Solana wallet to access your private records." }: { title?: string; text?: string }) {
  const { openConnect, session } = useSession();
  return <div className="panel empty large"><Wallet size={32} /><h2>{title}</h2><p>{text}</p>
    <button className="btn" onClick={openConnect} disabled={!session}>Connect wallet</button></div>;
}

export function WatchButton({ mint, symbol }: { mint: string; symbol: string }) {
  const { session, watchlist, toggleWatch } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = watchlist.data?.tokens.some(t => t.mint === mint) ?? false;
  return <span className="watch-wrap">
    <button type="button" className={`icon-button star ${saved ? "saved" : ""}`} disabled={busy || !session || watchlist.loading}
      aria-label={`${saved ? "Remove" : "Add"} ${symbol} ${saved ? "from" : "to"} watchlist`} aria-pressed={saved}
      onClick={async () => {
        setBusy(true); setError(null);
        try { await toggleWatch(mint); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
      }}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill={saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z" />
      </svg>
    </button>
    {error && <span className="loss small" role="alert">{error}</span>}
  </span>;
}
