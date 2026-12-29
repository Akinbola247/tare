import { cookies } from "next/headers";
import { AppShell } from "@/components/shell";
import { isNetwork, NETWORK_COOKIE } from "@/lib/network";
import { defaultNetwork } from "@/lib/server/network";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const saved = (await cookies()).get(NETWORK_COOKIE)?.value;
  return <AppShell initialNetwork={isNetwork(saved) ? saved : defaultNetwork()}>{children}</AppShell>;
}
