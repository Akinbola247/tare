"use client";

import { useEffect, useRef } from "react";
import type { Candle } from "@/lib/types";

export default function PriceChart({ data, mode, average }: { data: Candle[]; mode: "line" | "candles"; average?: number | null }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    let cleanup = () => {};
    void import("lightweight-charts").then(lc => {
      if (cancelled || !container.current) return;
      const last = data.at(-1)?.close ?? 1;
      const precision = last >= 1 ? 2 : Math.min(16, Math.max(4, Math.ceil(-Math.log10(last || 0.0001)) + 3));
      const chart = lc.createChart(container.current, {
        autoSize: true,
        layout: { background: { type: lc.ColorType.Solid, color: "#ffffff" }, textColor: "#6d5c6a", fontFamily: "DM Sans, sans-serif", attributionLogo: true },
        grid: { vertLines: { visible: false }, horzLines: { color: "#eee8ec" } },
        rightPriceScale: { borderVisible: false },
        timeScale: { borderVisible: false, timeVisible: true },
        localization: { priceFormatter: (p: number) => "$" + p.toFixed(precision) },
        handleScroll: { vertTouchDrag: false },
      });
      const priceFormat = { type: "price" as const, precision, minMove: 10 ** -precision };
      if (mode === "candles") {
        const series = chart.addSeries(lc.CandlestickSeries, {
          upColor: "#176b4d", downColor: "#b33445", borderVisible: false,
          wickUpColor: "#176b4d", wickDownColor: "#b33445", priceFormat,
        });
        series.setData(data.map(c => ({ ...c, time: c.time as import("lightweight-charts").UTCTimestamp })));
        if (average) series.createPriceLine({ price: average, color: "#a66b40", lineStyle: lc.LineStyle.Dashed, lineWidth: 1, title: "Avg. cost" });
      } else {
        const series = chart.addSeries(lc.AreaSeries, {
          lineColor: "#3b1d37", topColor: "rgba(59,29,55,.18)", bottomColor: "rgba(59,29,55,.01)", lineWidth: 2, priceFormat,
        });
        series.setData(data.map(c => ({ time: c.time as import("lightweight-charts").UTCTimestamp, value: c.close })));
        if (average) series.createPriceLine({ price: average, color: "#a66b40", lineStyle: lc.LineStyle.Dashed, lineWidth: 1, title: "Avg. cost" });
      }
      chart.timeScale().fitContent();
      cleanup = () => chart.remove();
    });
    return () => { cancelled = true; cleanup(); };
  }, [data, mode, average]);
  return <div ref={container} className="chart" role="img" aria-label={`Historical ${mode === "line" ? "line" : "candlestick"} price chart`} />;
}
