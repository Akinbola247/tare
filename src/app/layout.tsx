import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL || "https://tare-solana.fly.dev"),
  title: { default: "Tare: know what's yours to spend", template: "%s | Tare" },
  description: "Tare works out the tax you owe on your Solana trades, then lets you spend what's left with a virtual card.",
  openGraph: { siteName: "Tare", type: "website" },
  twitter: { card: "summary_large_image" },
  icons: { icon: "/brand/tare-mark-dark.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en"><body>{children}</body></html>;
}
