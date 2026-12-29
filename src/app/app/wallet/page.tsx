import type { Metadata } from "next";
import { WalletView } from "@/components/wallet";
export const metadata: Metadata = { title: "Wallet" };
export default async function Page({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const { address } = await searchParams;
  return <WalletView initialAddress={typeof address === "string" ? address : undefined} />;
}
