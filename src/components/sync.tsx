"use client";

import { useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/format";
import { errorMessage } from "@/lib/wallets";
import { useSession, type SyncState } from "./session";
import { ErrorBox } from "./ui";

export function SyncHistory() {
  const { ledger, refresh, network } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const stop = useRef(false);
  const state = ledger.data?.sync;

  async function run() {
    setBusy(true); setError(null); setCount(0); stop.current = false;
    try {
      let mode: "latest" | "older" = state?.started ? "latest" : "older";
      let retries = 0;
      // Import recent activity first, then continue through older history.
      for (let i = 0; i < 100 && !stop.current; i++) {
        const result = await api<SyncState & { processed: number; failure: string | null; total: number }>("sync", { mode });
        setCount(result.total);
        ledger.reload();
        if (result.failure) {
          if (retries < 2 && result.failure.includes("not yet available from Solana")) {
            retries++;
            await new Promise(resolve => setTimeout(resolve, 2000 * retries));
            mode = "older";
            continue;
          }
          throw new Error(result.failure);
        }
        retries = 0;
        if (result.complete) break;
        mode = "older";
        if (i >= 19) break;
      }
      refresh();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return <div className="sync">
    <div className="between wrap-flex">
      <div>
        <strong>{busy ? "Importing transactions from Solana…" : state?.complete ? "Wallet history imported" : state?.started ? "Wallet history is partially imported" : "Import your transaction history"}</strong>
        <p className="muted small" role="status">{network === "devnet" && !busy ? `${ledger.data?.rows.length ?? 0} devnet transactions saved. Tare records your devnet test funds, trades, and reserve transfers automatically.` : busy ? `${count} transactions saved.` : state?.complete ?
          `${ledger.data?.rows.length ?? 0} transactions saved. Sync to include new activity.` :
          "Cost basis is most accurate when the complete history is imported. Each sync continues where the previous one stopped."}</p>
      </div>
      {busy ? <button className="btn secondary" onClick={() => { stop.current = true; }}>Pause import</button> :
        <button className="btn" disabled={!ledger.data} onClick={() => void run()}><RefreshCw size={16} />{state?.started ? "Sync history" : "Import history"}</button>}
    </div>
    <ErrorBox error={error} />
  </div>;
}
