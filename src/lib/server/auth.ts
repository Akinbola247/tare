import "server-only";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { cookies } from "next/headers";
import { db } from "./db";
import { HttpError } from "./http";
import { decode58 } from "../format";

const COOKIE = "tare_session";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function createChallenge(wallet: string, host: string) {
  const id = randomBytes(24).toString("hex");
  const expires = Date.now() + 5 * 60 * 1000;
  const message = `Sign in to Tare\n\nDomain: ${host}\nWallet: ${wallet}\nNonce: ${id}\nExpires: ${new Date(expires).toISOString()}\n\nThis signature does not authorize a transaction.`;
  db().prepare("DELETE FROM challenges WHERE expires < ?").run(Date.now());
  db().prepare("INSERT INTO challenges(id,wallet,message,expires) VALUES(?,?,?,?)").run(id, wallet, message, expires);
  return { id, message };
}

export function verifySignature(wallet: string, message: string, signature: string): boolean {
  try {
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(decode58(wallet)).toString("base64url") },
      format: "jwk",
    });
    return verify(null, Buffer.from(message), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

export async function signIn(id: string, signature: string) {
  const row = db().prepare("DELETE FROM challenges WHERE id=? RETURNING wallet,message,expires").get(id) as
    { wallet: string; message: string; expires: number } | undefined;
  if (!row || row.expires < Date.now()) throw new HttpError(401, "Sign-in request expired. Please try again.");
  if (!verifySignature(row.wallet, row.message, signature)) throw new HttpError(401, "Wallet signature is invalid.");
  const token = randomBytes(32).toString("base64url");
  const maxAge = 7 * 24 * 60 * 60;
  db().prepare("DELETE FROM sessions WHERE expires < ?").run(Date.now());
  db().prepare("INSERT INTO sessions(hash,wallet,expires) VALUES(?,?,?)").run(hash(token), row.wallet, Date.now() + maxAge * 1000);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" && !process.env.APP_URL?.startsWith("http://"),
    sameSite: "lax",
    path: "/",
    maxAge,
  });
  return row.wallet;
}

export async function currentWallet(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const row = db().prepare("SELECT wallet,expires FROM sessions WHERE hash=?").get(hash(token)) as
    { wallet: string; expires: number } | undefined;
  return row && row.expires > Date.now() ? row.wallet : null;
}

export async function requireWallet(): Promise<string> {
  const wallet = await currentWallet();
  if (!wallet) throw new HttpError(401, "Connect your wallet to continue.");
  return wallet;
}

export async function signOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) db().prepare("DELETE FROM sessions WHERE hash=?").run(hash(token));
  jar.delete(COOKIE);
}
