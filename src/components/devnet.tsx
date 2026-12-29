"use client";

import { useState } from "react";
import { FlaskConical } from "lucide-react";
import { amount, api } from "@/lib/format";
import { USDC } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";
import { useSession } from "./session";
import { ErrorBox, explorer, sleep } from "./ui";

export function DevnetFunds() {
  const { wallet, portfolio, openConnect, refresh, session } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; signature?: string } | null>(null);
  const cash = portfolio.data?.holdings.find(h => h.token?.referenceMint === USDC);

  async function claim() {
    if (!wallet) { openConnect(); return; }
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = await api<{ signature: string; status: string }>("devnet/claim", {});
      setMessage({
        text: result.status === "confirmed" ? "1,000 tUSD received on devnet." : "Test funds submitted. Waiting for devnet confirmation.",
        signature: result.signature,
      });
      refresh();
      if (result.status !== "confirmed") {
        await sleep(3000);
        await api("sync", { mode: "latest" });
        refresh();
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return <section className="panel devnet-funds" aria-label="Devnet test funds">
    <div className="between wrap-flex">
      <div>
        <h2><FlaskConical size={19} aria-hidden="true" /> Devnet test funds</h2>
        <p className="muted small">Trade with test tokens on Solana devnet at live market prices. Tare pays the devnet network fees. Test tokens have no monetary value.</p>
      </div>
      <div className="actions">
        {wallet && <strong>{portfolio.data ? `${amount(cash?.amount ?? 0)} tUSD` : "—"}</strong>}
        <button type="button" className="btn" disabled={busy || !session || Boolean(cash && cash.amount >= 100)} onClick={() => void claim()}>
          {busy ? "Getting test funds…" : wallet ? "Get 1,000 tUSD" : "Connect wallet"}
        </button>
      </div>
    </div>
    <ErrorBox error={error} />
    {message && <p className="small" role="status">{message.text} {message.signature &&
      <a href={explorer(message.signature, "devnet")} target="_blank" rel="noreferrer">View transaction</a>}</p>}
  </section>;
}
