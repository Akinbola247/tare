"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, Download } from "lucide-react";
import { money } from "@/lib/format";
import { errorMessage } from "@/lib/wallets";
import { ErrorBox, Modal } from "./ui";

export interface ShareData { year: string; tax: number; gain: number; safe: number | null; balance: number | null; trades: number; example: boolean }

const W = 1200, H = 675;

function draw(canvas: HTMLCanvasElement, d: ShareData, hide: boolean) {
  const c = canvas.getContext("2d")!;
  const display = (size: number, weight = 700) => { c.font = `${weight} ${size}px Bricolage, sans-serif`; c.letterSpacing = `${-size * 0.04}px`; };
  const text = (size: number, weight = 500) => { c.font = `${weight} ${size}px "DM Sans", sans-serif`; c.letterSpacing = "0px"; };
  const fit = (value: string, x: number, y: number, size: number, width: number) => {
    while (display(size), c.measureText(value).width > width && size > 24) size -= 4;
    c.fillText(value, x, y);
  };
  c.fillStyle = "#ffb783"; c.fillRect(0, 0, W, H);
  c.fillStyle = "#3b1d37";
  display(56); c.fillText("tare", 72, 112);
  text(30, 600); c.textAlign = "right"; c.fillText(d.example ? "Example with made-up trades" : `My ${d.year} Solana taxes`, W - 72, 106); c.textAlign = "left";

  c.beginPath(); c.roundRect(72, 156, W - 144, 290, 28); c.fill();
  const showSafe = d.safe != null;
  const percent = d.safe != null && d.balance ? `${Math.floor(d.safe / d.balance * 100)}%` : null;
  c.fillStyle = "#e8d9e4"; text(32); c.fillText(showSafe ? hide ? "Of my USDC, safe to spend" : "Safe to spend" : "Estimated tax", 116, 224);
  c.fillStyle = "#fff"; fit(hide ? showSafe ? percent ?? "0%" : "Worked out" : money(showSafe ? d.safe : d.tax), 112, 382, 150, W - 232);

  const stats: [string, string][] = [
    ["Trades reviewed", d.trades.toLocaleString("en-US")],
    ["Realized gain / loss", hide ? "Hidden" : money(d.gain)],
    ["Estimated tax", hide ? "Hidden" : money(d.tax)],
  ];
  stats.forEach(([label, value], i) => {
    const x = 72 + i * 365;
    c.fillStyle = "#5a3a4f"; text(26); c.fillText(label, x, 506);
    c.fillStyle = "#3b1d37"; fit(value, x, 562, 48, 330);
  });
  text(26, 600); c.fillText("Know what's yours to spend.", 72, 632);
  c.textAlign = "right"; c.fillText(location.host, W - 72, 632); c.textAlign = "left";
}

const toBlob = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(b => b ? resolve(b) : reject(new Error("The picture could not be created.")), "image/png"));

export function SharePicture({ data, close }: { data: ShareData; close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hide, setHide] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([document.fonts.load("700 60px Bricolage"), document.fonts.load('500 30px "DM Sans"')]).catch(() => {}).then(() => {
      if (active && canvas.current) draw(canvas.current, data, hide);
    });
    return () => { active = false; };
  }, [data, hide]);

  const post = `https://x.com/intent/post?${new URLSearchParams({
    text: "I checked how much of my Solana trading money is really mine to spend after tax. Free, no wallet connection needed:",
    url: typeof window === "undefined" ? "" : window.location.origin,
  })}`;

  return <Modal title="Share your review" onClose={close}>
    <canvas ref={canvas} width={W} height={H} className="share-canvas" role="img" aria-label="Preview of your tax review picture" />
    <label className="check"><input type="checkbox" checked={hide} onChange={e => { setHide(e.target.checked); setCopied(false); }} />Hide dollar amounts</label>
    <p className="muted small">The picture never includes your wallet address. Nothing is posted until you do it yourself.</p>
    <ErrorBox error={error} />
    <div className="actions">
      <button type="button" className="btn" onClick={async () => {
        setError(null);
        try {
          const url = URL.createObjectURL(await toBlob(canvas.current!));
          const a = document.createElement("a");
          a.href = url; a.download = `tare-${data.year}-review.png`; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (e) { setError(errorMessage(e)); }
      }}><Download size={17} />Download picture</button>
      <button type="button" className="btn secondary" onClick={async () => {
        setError(null);
        try { await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(canvas.current!) })]); setCopied(true); }
        catch { setError("Your browser could not copy the picture. Download it instead."); }
      }}><Copy size={17} />{copied ? "Copied" : "Copy picture"}</button>
      <a className="btn secondary" href={post} target="_blank" rel="noreferrer">Write a post on X</a>
    </div>
  </Modal>;
}
