import type { Metadata } from "next";
import { Markets } from "@/components/markets";
export const metadata: Metadata = { title: "Markets" };
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  return <Markets initialQuery={typeof q === "string" ? q.slice(0, 64) : ""} />;
}
