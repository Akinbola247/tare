"use client";

/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertCircle, LoaderCircle, X } from "lucide-react";
import { api, short } from "@/lib/format";
import type { Token } from "@/lib/types";
import { errorMessage } from "@/lib/wallets";

export function Logo({ dark = false }: { dark?: boolean }) {
  return <Link href="/" className="logo" aria-label="Tare home">
    <img src={dark ? "/brand/tare-mark-dark.svg" : "/brand/tare-mark.svg"} alt="" width={38} height={38} />
    <span>tare</span>
  </Link>;
}

export function TokenIcon({ token, mint }: { token?: Token | null; mint: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  return <span className="token-icon" aria-hidden="true">
    {token?.icon && failed !== token.icon
      ? <img src={token.icon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(token.icon)} />
      : (token?.symbol || mint).slice(0, 2).toUpperCase()}
  </span>;
}

export function TokenLink({ token, mint }: { token?: Token | null; mint: string }) {
  return <Link className="token-link" href={`/app/trade/${token?.referenceMint || mint}`}>
    <TokenIcon token={token} mint={mint} />
    <span><strong>{token?.symbol || short(mint)}</strong><small>{token ? (token.verified ? token.name : `${token.name} · ${short(mint)}`) : short(mint)}</small></span>
  </Link>;
}

export function Change({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="muted">—</span>;
  return <span className={value > 0 ? "gain" : value < 0 ? "loss" : ""}>{value > 0 ? "+" : ""}{value.toFixed(2)}%</span>;
}

export function Loading({ text = "Loading…" }: { text?: string }) {
  return <div className="empty" role="status"><LoaderCircle className="spin" size={22} /><span>{text}</span></div>;
}

export function ErrorBox({ error, retry }: { error: string | null | undefined; retry?: () => void }) {
  if (!error) return null;
  return <div className="notice error" role="alert"><AlertCircle size={18} /><span>{error}</span>
    {retry && <button type="button" className="text-button" onClick={retry}>Try again</button>}</div>;
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="modal" aria-labelledby={id}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === ref.current) onClose(); }}>
    <div className="modal-inner">
      <div className="between modal-head"><h2 id={id}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div>
      {children}
    </div>
  </dialog>;
}

export function PageHead({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="page-head"><div><h1>{title}</h1><p>{description}</p></div>{children && <div className="actions">{children}</div>}</div>;
}

interface Resource<T> { key: string | null; data: T | null; error: string | null; loading: boolean }

export function useResource<T>(path: string | null, refreshMs = 0) {
  const [state, setState] = useState<Resource<T>>({ key: null, data: null, error: null, loading: Boolean(path) });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(r => r + 1), []);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const data = await api<T>(path, undefined, controller.signal);
        if (!controller.signal.aborted) setState({ key: path, data, error: null, loading: false });
      } catch (e) {
        if (!controller.signal.aborted) setState(s => ({
          key: path, data: s.key === path ? s.data : null, error: errorMessage(e), loading: false,
        }));
      } finally { busy = false; }
    };
    void load();
    const timer = refreshMs ? setInterval(() => { if (!document.hidden) void load(); }, refreshMs) : undefined;
    return () => { controller.abort(); if (timer) clearInterval(timer); };
  }, [path, revision, refreshMs]);
  const current = state.key === path && path !== null;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: Boolean(path) && (!current || state.loading),
    reload,
  };
}

export function useDebounced<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

export function Row({ label, children, total = false }: { label: ReactNode; children: ReactNode; total?: boolean }) {
  return <div className={total ? "row total" : "row"}><dt>{label}</dt><dd>{children}</dd></div>;
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const explorer = (signature: string, cluster = "mainnet") =>
  `https://solscan.io/tx/${signature}${cluster === "devnet" ? "?cluster=devnet" : ""}`;

export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try { return new URL(value).protocol === "https:" ? value : undefined; } catch { return undefined; }
}
