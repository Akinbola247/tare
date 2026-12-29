"use client";

import { useState } from "react";
import { api } from "@/lib/format";
import { errorMessage } from "@/lib/wallets";
import { ErrorBox, Modal } from "./ui";

export function DeleteAccount({ close }: { close: () => void }) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <Modal title="Delete your Tare data" onClose={() => { if (!busy) close(); }}>
    <p>This deletes your saved settings, watchlist, imported history, and payment records from Tare. Export any records you want to keep first. Transactions on Solana and virtual cards issued by Vibed remain with those services.</p>
    <label className="field">Type DELETE to confirm<input value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>
    <ErrorBox error={error} />
    <button className="btn" disabled={busy || confirmation !== "DELETE"} onClick={async () => {
      setBusy(true);
      try { await api("account/delete", { confirmation }); // Reload to clear all in-memory session state.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = "/"; }
      catch (e) { setError(errorMessage(e)); setBusy(false); }
    }}>{busy ? "Deleting…" : "Delete my data"}</button>
  </Modal>;
}
