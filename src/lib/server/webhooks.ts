import "server-only";
import { db, transaction } from "./db";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = Record<string, any>;

const messages: Record<string, string> = {
  "card.issued": "Your virtual card was created.",
  "card.failed": "Your virtual card could not be issued or activated. Check your virtual card payments.",
  "card.transaction": "There is a new transaction on your virtual card.",
  "card.otp": "A verification code arrived. Open Verification codes on your virtual card to view it.",
  "topup.completed": "Your virtual card top-up is complete.",
  "topup.failed": "Your virtual card top-up failed. Check your virtual card payments.",
  "payment.completed": "Your virtual card payment is complete.",
  "payment.failed": "Your virtual card payment failed. See your virtual card payments for what to do next.",
  "payment.expired": "Your virtual card payment link expired.",
  "payment.underpaid": "Your virtual card payment was less than the required amount. See your virtual card payments for what to do next.",
};

export function processWebhook(event: { id: string | number; type?: string; data?: Raw }) {
  const type = typeof event.type === "string" ? event.type : "";
  const data: Raw = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data : {};
  const payment: Raw = data.payment && typeof data.payment === "object" ? data.payment : {};
  transaction(() => {
    const database = db();
    const inserted = database.prepare("INSERT OR IGNORE INTO webhook_events(id,created) VALUES(?,?)").run(String(event.id), Date.now());
    if (!inserted.changes) return;
    if (type === "balance.low") {
      console.warn(JSON.stringify({ event: "vibed_balance_low" }));
      return;
    }
    if (!Object.hasOwn(messages, type)) return;

    let wallet: string | null = null;
    // Test and real cards share one webhook, so work out which one this event belongs to.
    let sandbox: number | null = null;
    if (type.startsWith("payment.") && payment.id != null) {
      const rows = database.prepare("SELECT id,wallet,data FROM card_payments WHERE CAST(json_extract(data,'$.id') AS TEXT)=?").all(String(payment.id)) as
        { id: string; wallet: string; data: string }[];
      const row = rows[0];
      if (row) {
        const ref = payment.client_ref ?? data.client_ref;
        if (ref != null && ref !== row.wallet) return;
        wallet = row.wallet;
        const current = JSON.parse(row.data);
        sandbox = current.tare_sandbox ?? 1;
        const status = type.slice("payment.".length);
        if (current.status !== "completed") {
          const next = { ...current, status };
          if (payment.card_id != null) next.card_id = payment.card_id;
          database.prepare("UPDATE card_payments SET data=? WHERE id=?").run(JSON.stringify(next), row.id);
          // Vibed keeps this money in Tare's balance, so the operator has to refund the customer.
          if (!sandbox && ["failed", "underpaid"].includes(status)) {
            console.warn(JSON.stringify({ event: "card_payment_needs_refund", payment: String(payment.id), status }));
          }
        }
      }
    } else {
      const ref = data.client_ref;
      if (typeof ref === "string") {
        const known = database.prepare(`
          SELECT 1 AS found FROM card_payments WHERE wallet=?
          UNION ALL SELECT 1 FROM sessions WHERE wallet=?
          UNION ALL SELECT 1 FROM settings WHERE wallet=?
          LIMIT 1`).get(ref, ref, ref);
        if (known) wallet = ref;
        if (known && data.card_id != null) {
          const owner = database.prepare("SELECT json_extract(data,'$.tare_sandbox') AS sandbox FROM card_payments WHERE wallet=? AND json_extract(data,'$.card_id')=? LIMIT 1")
            .get(ref, String(data.card_id)) as { sandbox: number | null } | undefined;
          if (owner) sandbox = owner.sandbox ?? 1;
        }
        if (known && sandbox === null) {
          // An update can arrive before its payment has a card ID. If every payment it could belong to is of one kind, so is the card.
          const kinds = database.prepare(`
            SELECT DISTINCT COALESCE(json_extract(data,'$.tare_sandbox'),1) AS sandbox FROM card_payments
            WHERE wallet=? AND (? OR json_extract(data,'$.card_id') IS NULL)`)
            .all(ref, data.card_id == null ? 1 : 0) as { sandbox: number }[];
          if (kinds.length === 1) sandbox = kinds[0].sandbox;
        }
      }
    }
    if (!wallet) return;
    database.prepare("INSERT INTO card_notifications(id,wallet,type,message,created,sandbox) VALUES(?,?,?,?,?,?)")
      .run(String(event.id), wallet, type, messages[type], Date.now(), sandbox);
    database.prepare(`DELETE FROM card_notifications WHERE wallet=? AND id NOT IN
      (SELECT id FROM card_notifications WHERE wallet=? ORDER BY created DESC, rowid DESC LIMIT 30)`).run(wallet, wallet);
  });
}

export function cardNotifications(wallet: string, sandbox: boolean) {
  return db().prepare("SELECT id,type,message,created FROM card_notifications WHERE wallet=? AND (sandbox IS NULL OR sandbox=?) ORDER BY created DESC, rowid DESC LIMIT 10")
    .all(wallet, sandbox ? 1 : 0) as { id: string; type: string; message: string; created: number }[];
}
