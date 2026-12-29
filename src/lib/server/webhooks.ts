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
  "topup.failed": "Your virtual card top-up failed. Vibed reports that the funds were refunded.",
  "payment.completed": "Your virtual card payment is complete.",
  "payment.failed": "Your virtual card payment failed. Contact Vibed support if you need help.",
  "payment.expired": "Your virtual card payment link expired.",
  "payment.underpaid": "Your virtual card payment was less than the required amount. Contact Vibed support.",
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
    if (type.startsWith("payment.") && payment.id != null) {
      const rows = database.prepare("SELECT id,wallet,data FROM card_payments WHERE CAST(json_extract(data,'$.id') AS TEXT)=?").all(String(payment.id)) as
        { id: string; wallet: string; data: string }[];
      const row = rows[0];
      if (row) {
        const ref = payment.client_ref ?? data.client_ref;
        if (ref != null && ref !== row.wallet) return;
        wallet = row.wallet;
        const current = JSON.parse(row.data);
        const status = type.slice("payment.".length);
        if (current.status !== "completed") {
          const next = { ...current, status };
          if (payment.card_id != null) next.card_id = payment.card_id;
          database.prepare("UPDATE card_payments SET data=? WHERE id=?").run(JSON.stringify(next), row.id);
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
      }
    }
    if (!wallet) return;
    database.prepare("INSERT INTO card_notifications(id,wallet,type,message,created) VALUES(?,?,?,?,?)")
      .run(String(event.id), wallet, type, messages[type], Date.now());
    database.prepare(`DELETE FROM card_notifications WHERE wallet=? AND id NOT IN
      (SELECT id FROM card_notifications WHERE wallet=? ORDER BY created DESC, rowid DESC LIMIT 30)`).run(wallet, wallet);
  });
}

export function cardNotifications(wallet: string) {
  return db().prepare("SELECT id,type,message,created FROM card_notifications WHERE wallet=? ORDER BY created DESC, rowid DESC LIMIT 10")
    .all(wallet) as { id: string; type: string; message: string; created: number }[];
}
