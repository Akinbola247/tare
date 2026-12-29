"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ArrowLeftRight, ChartNoAxesCombined, CreditCard, FileText, LogOut, PiggyBank, ScanLine, SlidersHorizontal, Star } from "lucide-react";
import { api, money, short } from "@/lib/format";
import { SessionProvider, useSession } from "./session";
import { ErrorBox, Logo, Modal } from "./ui";
import { DeleteAccount } from "./privacy";
import { draftSettings, taxDraft, TaxProfileFields } from "./tax-profile";
import { COUNTRIES, taxConfigured } from "@/lib/tax";
import { errorMessage } from "@/lib/wallets";
import type { Network } from "@/lib/network";

const nav = [
  { href: "/app/cards", label: "Virtual card", icon: CreditCard },
  { href: "/app/markets", label: "Markets", icon: ChartNoAxesCombined },
  { href: "/app/trade", label: "Trade", icon: ArrowLeftRight },
  { href: "/app/wallet", label: "Wallet", icon: ScanLine },
  { href: "/app/records", label: "Tax records", icon: FileText },
  { href: "/app/watchlist", label: "Watchlist", icon: Star },
  { href: "/app/reserves", label: "Tax reserve", icon: PiggyBank },
];

function SettingsDialog({ close }: { close: () => void }) {
  const { ledger } = useSession();
  const [draft, setDraft] = useState(() => {
    const current = ledger.data?.settings;
    if (!current || (current.taxRate == null && !current.country)) {
      return taxDraft({ country: "US", taxRate: null, longTermRate: null, method: "fifo" });
    }
    return taxDraft(current);
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return <Modal title="Tax settings" onClose={close}>
    <form className="stack" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setError(null);
      try {
        await api("settings", draftSettings(draft));
        ledger.reload(); close();
      } catch (err) { setError(err instanceof Error ? err.message : "Could not save settings."); } finally { setBusy(false); }
    }}>
      <TaxProfileFields value={draft} onChange={setDraft} />
      <p className="muted small">Tare uses these settings to estimate your tax reserve. It never removes tax automatically.</p>
      <ErrorBox error={error} />
      <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    </form>
    <div className="between"><Link href="/privacy" className="text-link">Privacy</Link>
      <button type="button" className="text-button loss" onClick={() => setDeleting(true)}>Delete my data</button></div>
    {deleting && <DeleteAccount close={() => setDeleting(false)} />}
  </Modal>;
}

function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { wallet, session, sessionError, openConnect, signOut, portfolio, ledger, network, setNetwork, networkLocked } = useSession();
  const [settings, setSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = portfolio.data?.holdings.reduce((s, h) => s + (h.value ?? 0), 0);
  return <div className="app-shell">
    <a href="#main" className="skip">Skip to content</a>
    <aside className="sidebar">
      <div><Logo /><p className="tagline">Know what&apos;s yours to spend.</p></div>
      <nav aria-label="Application navigation">
        {nav.map(({ href, label, icon: Icon }) => <Link key={href} href={href}
          aria-current={path === href || path.startsWith(href + "/") ? "page" : undefined}>
          <Icon size={19} /><span>{label}</span>
        </Link>)}
      </nav>
      <div className="sidebar-bottom">
        {wallet ? <>
          <span>Wallet balance</span><strong>{portfolio.data ? money(total) : "—"}</strong>
          <Link href="/app/wallet">{short(wallet)} on Solana {network}</Link>
        </> : <span>Your wallet. Your approval.</span>}
      </div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <div className="network">
          <div className="segmented network-toggle" role="group" aria-label="Solana network">
            {(["devnet", "mainnet"] as const).map(n => <button key={n} type="button" aria-pressed={network === n}
              disabled={networkLocked} onClick={() => setNetwork(n)}>{n === "devnet" ? "Devnet" : "Mainnet"}</button>)}
          </div>
          <span><span className="dot" /> {network === "devnet" ? "Solana devnet · Test funds" :
            session && !session.tradingEnabled ? "Solana mainnet · Transactions disabled" : "Solana mainnet"}</span>
        </div>
        <div className="actions">
          {wallet && <button className="btn secondary small-btn" disabled={!ledger.data} onClick={() => setSettings(true)}>
            <SlidersHorizontal size={16} />{ledger.data && taxConfigured(ledger.data.settings) ? ledger.data.settings.country && ledger.data.settings.country !== "custom" ? `${COUNTRIES[ledger.data.settings.country].short} tax profile` : `Tax rate ${ledger.data.settings.taxRate}%` : "Set tax rate"}
          </button>}
          {wallet ? <>
            <Link className="btn" href="/app/wallet">{short(wallet)}</Link>
            <button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => signOut().catch(e => setError(errorMessage(e)))}><LogOut size={18} /></button>
          </> : <button className="btn" onClick={openConnect}>Connect wallet</button>}
        </div>
      </header>
      <main id="main" className="content">
        <ErrorBox error={error || sessionError} />
        <div key={`${wallet || "anonymous"}:${network}`}>{children}</div>
      </main>
    </div>
    {settings && wallet && <SettingsDialog close={() => setSettings(false)} />}
  </div>;
}

export function AppShell({ children, initialNetwork }: { children: ReactNode; initialNetwork: Network }) {
  return <SessionProvider initialNetwork={initialNetwork}><Shell>{children}</Shell></SessionProvider>;
}
