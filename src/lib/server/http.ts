import "server-only";
import { ZodError } from "zod";
import { isAddress } from "../format";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function address(value: string | null | undefined): string {
  if (!value || !isAddress(value)) throw new HttpError(400, "Enter a valid Solana address.");
  return value;
}

export function json(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(data, { ...init, headers });
}

export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      return await fn(req);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, { status: error.status });
      if (error instanceof ZodError) return json({ error: error.issues[0]?.message || "Invalid request." }, { status: 400 });
      console.error("Request failed", req.method, new URL(req.url).pathname, error instanceof Error ? error.message : "Unknown error");
      const g = globalThis as unknown as { tareErrors?: number[] };
      const errors = g.tareErrors ??= [];
      if (errors.length >= 1000) errors.shift();
      errors.push(Date.now());
      return json({ error: "Something went wrong. Please try again." }, { status: 500 });
    }
  };
}

export async function body(req: Request): Promise<unknown> {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (origin) {
    let originHost = "";
    try { originHost = new URL(origin).host; } catch { /* rejected below */ }
    if (originHost !== host) throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  if (!req.headers.get("content-type")?.includes("application/json")) throw new HttpError(415, "Expected a JSON request.");
  const text = await req.text();
  if (text.length > 20000) throw new HttpError(413, "Request is too large.");
  try { return JSON.parse(text); } catch { throw new HttpError(400, "Invalid JSON request."); }
}

const limits = new Map<string, { count: number; reset: number }>();
export function rateLimit(req: Request, scope: string, max = 120, windowMs = 60000) {
  const ip = req.headers.get("fly-client-ip") || req.headers.get("x-real-ip") || "local";
  const key = `${scope}:${ip}`;
  const now = Date.now();
  if (limits.size > 10000) {
    for (const [k, v] of limits) if (v.reset < now) limits.delete(k);
  }
  const current = limits.get(key);
  if (!current || current.reset < now) {
    limits.set(key, { count: 1, reset: now + windowMs });
    return;
  }
  if (++current.count > max) throw new HttpError(429, "Too many requests. Please wait a minute and try again.");
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function external<T>(url: string, init: RequestInit = {}, service = "Data provider"): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15000) });
    } catch {
      if (attempt < 1 && (!init.method || init.method === "GET")) continue;
      throw new HttpError(502, `${service} is unavailable. Please try again.`);
    }
    if (response.ok) return await response.json() as T;
    const retryable = response.status === 429 || response.status >= 500;
    if (retryable && attempt < 2 && (!init.method || init.method === "GET")) {
      await sleep(500 * 2 ** attempt);
      continue;
    }
    let detail = "";
    try {
      const data = await response.json();
      detail = typeof data.error === "string" ? data.error : data.error?.message || data.message || data.errorMessage || "";
    } catch { /* no structured error */ }
    if (response.status === 429) throw new HttpError(429, `${service} is receiving too many requests. Please try again shortly.`);
    throw new HttpError(response.status >= 400 && response.status < 500 ? 400 : 502,
      `${service}: ${String(detail || `request failed (${response.status})`).slice(0, 300)}`);
  }
  throw new HttpError(502, `${service} is unavailable.`);
}

export function invalidate(key: string) {
  cache.delete(key);
}

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
export function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as Promise<T>;
  if (cache.size > 2000) {
    for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
    if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  }
  const value = load();
  cache.set(key, { expires: now + ttl, value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}
