import type { Network } from "./network";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function decode58(value: string): Uint8Array {
  if (!value) throw new Error("Empty base58 value");
  let n = 0n;
  for (const c of value) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("Invalid base58 value");
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of value) {
    if (c !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export function encode58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function isAddress(value: string): boolean {
  try {
    return value.length >= 32 && value.length <= 44 && decode58(value).length === 32;
  } catch {
    return false;
  }
}

export function toRaw(value: string, decimals: number): string {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error("Enter a positive decimal amount.");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) throw new Error(`This asset supports up to ${decimals} decimal places.`);
  const raw = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
  if (raw <= 0n || raw > 18446744073709551615n) throw new Error("Enter an amount within the supported range.");
  return raw.toString();
}

export function fromRaw(raw: string | bigint, decimals: number): number {
  const n = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  return Number(n / base) + Number(n % base) / Number(base);
}

export function rawToDecimal(raw: string | bigint, decimals: number): string {
  const s = BigInt(raw).toString().padStart(decimals + 1, "0");
  if (!decimals) return s;
  const fraction = s.slice(-decimals).replace(/0+$/, "");
  return s.slice(0, -decimals) + (fraction ? "." + fraction : "");
}

export function exceedsBalance(value: string, raw: string, decimals: number): boolean {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(value);
  if (!match || (!match[1] && !match[2])) return Number(value) > fromRaw(raw, decimals);
  const whole = match[1] || "0";
  const fraction = (match[2] || "").replace(/0+$/, "");
  const scale = Math.max(decimals, fraction.length);
  const entered = BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, "0") || "0");
  return entered > BigInt(raw) * 10n ** BigInt(scale - decimals);
}

export function money(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? "−" : "") + formatted;
}

export function price(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0.00";
  if (Math.abs(n) < 0.01) {
    return "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 4, maximumFractionDigits: 20 });
  }
  return money(n);
}

export function amount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) > 0 && Math.abs(n) < 1 ? 8 : 4 });
}

export function compact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
}

export const short = (s: string) => (s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s);
export const date = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

let clientNetwork: Network | null = null;

export function setClientNetwork(value: Network) {
  clientNetwork = value;
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const inApp = typeof window !== "undefined" && (window.location.pathname === "/app" || window.location.pathname.startsWith("/app/"));
  const selected = inApp ? clientNetwork : "mainnet";
  const res = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(selected ? { "X-Tare-Network": selected } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    cache: "no-store",
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({ error: "The server returned an unreadable response." }));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data as T;
}
