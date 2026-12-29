"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { BadgeCheck, RefreshCw, Search } from "lucide-react";
import { compact, price } from "@/lib/format";
import type { Token } from "@/lib/types";
import { Change, ErrorBox, Loading, PageHead, TokenLink, useDebounced, useResource } from "./ui";
import { ConnectPrompt, useSession, WatchButton } from "./session";

export const categoryLabels: Record<string, string> = {
  all: "All markets", trending: "Trending", traded: "Most traded", new: "New tokens",
  major: "Major", stocks: "Tokenized stocks", meme: "Memecoins", stable: "Stablecoins",
  defi: "DeFi", lst: "Liquid staking", rwa: "Real-world assets",
};
interface MarketData { tokens: Token[]; warnings: string[]; updatedAt: number }

type Sort = "volume" | "marketCap" | "liquidity" | "change" | "price" | "holders";

export function TokenTable({ tokens, limit = 30 }: { tokens: Token[]; limit?: number }) {
  const [visible, setVisible] = useState(limit);
  return <>
    <div className="table-wrap"><table className="market-table">
      <thead><tr><th><span className="sr-only">Watchlist</span></th><th>Asset</th><th className="right">Price</th>
        <th className="right">24h</th><th className="right hide-mobile">24h volume</th>
        <th className="right hide-mobile">Market cap</th><th className="right hide-tablet">Liquidity</th><th className="right">Action</th></tr></thead>
      <tbody>{tokens.slice(0, visible).map(t => <tr key={t.mint}>
        <td className="star-cell"><WatchButton mint={t.mint} symbol={t.symbol} /></td>
        <td><TokenLink token={t} mint={t.mint} /></td>
        <td className="right strong">{price(t.price)}</td>
        <td className="right"><Change value={t.change} /></td>
        <td className="right hide-mobile">{compact(t.volume)}</td>
        <td className="right hide-mobile">{compact(t.marketCap)}</td>
        <td className="right hide-tablet">{compact(t.liquidity)}</td>
        <td className="right"><Link className="text-link" href={`/app/trade/${t.mint}`} aria-label={`Trade ${t.symbol}`}>Trade</Link></td>
      </tr>)}</tbody>
    </table></div>
    {tokens.length > visible && <div className="table-footer"><button className="btn secondary" onClick={() => setVisible(v => v + 30)}>Show more ({tokens.length - visible} remaining)</button></div>}
  </>;
}

export function Markets({ initialQuery = "" }: { initialQuery?: string }) {
  const { network } = useSession();
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState(initialQuery);
  const query = useDebounced(search.trim());
  const [sort, setSort] = useState<Sort>("volume");
  const [verified, setVerified] = useState(false);
  const tooShort = query.length === 1;
  const resource = useResource<MarketData>(tooShort ? null : `markets?category=${category}${query ? "&q=" + encodeURIComponent(query) : ""}`, 60000);
  const tokens = useMemo(() => {
    const list = (resource.data?.tokens ?? []).filter(t => !verified || t.verified);
    if (category === "new" && sort === "volume") return list;
    return [...list].sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity));
  }, [resource.data, sort, verified, category]);

  const overview = useMemo(() => {
    const all = resource.data?.tokens ?? [];
    return {
      volume: all.reduce((s, t) => s + (t.volume ?? 0), 0),
      up: all.filter(t => (t.change ?? 0) > 0).length,
      down: all.filter(t => (t.change ?? 0) < 0).length,
    };
  }, [resource.data]);

  return <>
    <PageHead title="Markets" description="Explore Solana assets, from major cryptocurrencies to tokenized stocks and real-world assets." />
    {network === "devnet" && <div className="notice">Devnet is selected. Choose any asset to trade its devnet test token at the live market price.</div>}
    <div className="stats-grid">
      <div className="stat dark-stat"><span>Assets in this view</span><strong>{resource.data ? resource.data.tokens.length : "—"}</strong></div>
      <div className="stat"><span>Combined 24h volume</span><strong>{resource.data ? compact(overview.volume) : "—"}</strong></div>
      <div className="stat"><span>Rising in 24h</span><strong className="gain">{resource.data ? overview.up : "—"}</strong></div>
      <div className="stat"><span>Falling in 24h</span><strong className="loss">{resource.data ? overview.down : "—"}</strong></div>
    </div>
    <section className="panel">
      <div className="toolbar">
        <label className="search"><Search size={18} /><input aria-label="Search tokens" placeholder="Search by token name, symbol, or address" maxLength={64}
          value={search} onChange={e => setSearch(e.target.value)} /></label>
        <div className="actions">
          <label className="check"><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} /><BadgeCheck size={16} />Verified only</label>
          <select aria-label="Sort markets" value={sort} onChange={e => setSort(e.target.value as Sort)}>
            <option value="volume">{category === "new" ? "Newest first" : "24h volume"}</option>
            <option value="marketCap">Market cap</option><option value="liquidity">Liquidity</option>
            <option value="change">Top gainers</option><option value="holders">Holders</option><option value="price">Price</option>
          </select>
          <button className="icon-button" aria-label="Refresh markets" onClick={resource.reload}><RefreshCw size={18} /></button>
        </div>
      </div>
      <div className="chips" aria-label="Market categories">
        {Object.entries(categoryLabels).map(([id, label]) => <button key={id} className={category === id ? "chip active" : "chip"}
          aria-pressed={category === id} onClick={() => setCategory(id)}>{label}</button>)}
      </div>
      {resource.data?.warnings.map(w => <div className="notice" key={w}>{w}</div>)}
      <ErrorBox error={resource.error} retry={resource.reload} />
      {resource.loading && <Loading text="Loading live markets…" />}
      {tooShort && <div className="empty">Enter at least two characters to search.</div>}
      {resource.data && (tokens.length ? <TokenTable key={`${category}:${query}:${verified}`} tokens={tokens} /> :
        <div className="empty"><h2>No tokens found</h2><p>Try another search or choose a different category.</p>
          {category !== "all" && <button className="btn secondary" onClick={() => setCategory("all")}>Search all markets</button>}</div>)}
    </section>
    <p className="footnote">Market data from Jupiter and DexScreener. Search covers Solana tokens beyond the lists shown here.
      {resource.data && ` Updated ${new Date(resource.data.updatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`}</p>
  </>;
}

export function Watchlist() {
  const { wallet, watchlist } = useSession();
  return <>
    <PageHead title="Watchlist" description="Keep the assets you follow in one place.">
      <Link className="btn secondary" href="/app/markets">Explore markets</Link>
    </PageHead>
    {!wallet ? <ConnectPrompt title="Save assets to your watchlist" text="Connect your wallet to save assets and see them whenever you return." /> :
      <section className="panel">
        <ErrorBox error={watchlist.error} retry={watchlist.reload} />
        {watchlist.loading && <Loading />}
        {watchlist.data && (watchlist.data.tokens.length ? <TokenTable tokens={watchlist.data.tokens} /> :
          <div className="empty large"><h2>Your watchlist is empty</h2><p>Select the star beside any asset to save it here.</p>
            <Link href="/app/markets" className="btn">Explore markets</Link></div>)}
      </section>}
  </>;
}

export function TokenPicker({ onSelect, onClose }: { onSelect: (mint: string) => void; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim());
  const data = useResource<MarketData>(query.length === 1 ? null : `markets?category=all${query ? "&q=" + encodeURIComponent(query) : ""}`);
  return <div>
    <label className="search"><Search size={18} /><input autoFocus aria-label="Search for a trading asset" placeholder="Name, symbol, or token address" value={search} onChange={e => setSearch(e.target.value)} /></label>
    <ErrorBox error={data.error} retry={data.reload} />
    {data.loading && <Loading />}
    <div className="picker-list">
      {data.data?.tokens.slice(0, 50).map(t => <button className="picker-item" key={t.mint}
        onClick={() => { onSelect(t.mint); onClose(); }}>
        <span><strong>{t.symbol}</strong><small>{t.name}</small></span><span>{price(t.price)}</span>
      </button>)}
      {data.data && !data.data.tokens.length && <div className="empty">No tokens found.</div>}
    </div>
  </div>;
}
