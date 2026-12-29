import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Trade } from "@/components/trade";
import { isAddress } from "@/lib/format";
export const metadata: Metadata = { title: "Trade" };
export default async function Page({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isAddress(mint)) notFound();
  return <Trade key={mint} mint={mint} />;
}
