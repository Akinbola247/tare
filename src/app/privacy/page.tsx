import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy" };

export default function Privacy() {
  return <main className="legal">
    <Link href="/" className="text-link">Back to Tare</Link>
    <h1>Privacy</h1>
    <p>Tare stores your Solana wallet address, imported transaction history, transaction labels, tax settings, watchlist, and records of transactions and virtual card payments you make through Tare.</p>
    <p>If you use the free wallet tax review without signing in, Tare temporarily stores the public Solana transactions for that address for up to 24 hours, with removal during the next maintenance run. Corrections you make in this review are stored only in your browser and are removed when you clear the review.</p>
    <p>Tare keeps daily totals of how often wallet reviews are started, completed, repeated, and downloaded, and how often tax records are exported and reserve transfers are confirmed. These totals contain no wallet addresses, IP addresses, or other identifiers. To count repeat reviews, your browser stores the date of your last review and tells Tare only that a review was repeated.</p>
    <p>A session cookie keeps you signed in after you verify your wallet. Tare does not collect your wallet&apos;s private key or recovery phrase.</p>
    <p>To provide the service, Tare requests data from Solana RPC providers, Jupiter, DexScreener, GeckoTerminal, CoinGecko, and DefiLlama. If you use Vibed trading or virtual cards, the information needed for those services is sent to Vibed. Revealed virtual card details are not stored in Tare&apos;s database.</p>
    <p>You can delete the data Tare stores for your account from the tax settings dialog. Deleting Tare data does not delete public blockchain transactions or close virtual cards held with Vibed. Deleted data can remain in backups for up to seven days.</p>
  </main>;
}
