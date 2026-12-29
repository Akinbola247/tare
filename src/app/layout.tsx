import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Tare — Know what stays yours", template: "%s — Tare" },
  description: "Trade on Solana and see what you'll keep after fees and estimated taxes before you sell.",
  icons: { icon: "/brand/tare-mark-dark.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en"><body>{children}</body></html>;
}
