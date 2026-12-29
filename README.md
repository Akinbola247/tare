# Tare

**Know what's yours to spend.** Tare works out the tax you owe on your Solana trades, then lets you spend what's left with a virtual card.

[Open Tare](https://tare-solana.fly.dev) · [Try a test card](https://tare-solana.fly.dev/#card-demo) · [See an example](https://tare-solana.fly.dev/?example) · [Get a free 2026 tax review](https://tare-solana.fly.dev/#tax-review)

## Why Tare

Swapping one token for another is usually a taxable event, but most trading apps only show the price. Traders often find out what they owe months later, after they've spent the money.

Tare puts the whole result in front of you when it matters: what the tokens cost you, what the trade costs, how much tax to set aside, and what's left to spend.

## What you can do

**Know what's yours to spend.** Tare subtracts the tax you still owe from your USDC and USDT, then suggests the most you can load onto a virtual card, including fees. Cards are issued by [Vibed](https://vibed.cards).

**Try a card without a wallet.** Load a [test card](https://tare-solana.fly.dev/#card-demo) with an example wallet's money, buy a coffee, then try to spend the tax money. The payment is declined, because that money was never on the card.

**Review a wallet for free.** Paste any Solana address to see its realized gains, losses, and estimated taxes for 2026. Fix anything Tare couldn't identify, then download a CSV for your accountant. You don't need an account or a wallet connection. To see a finished review first, open the [example](https://tare-solana.fly.dev/?example).

**See your real profit before you sell.** Every sale quote shows your proceeds, original cost, gain or loss, suggested tax reserve, and what you keep.

**Trade across Solana.** Browse major assets, memecoins, stablecoins, DeFi, liquid staking, tokenized stocks, and real-world assets, with charts, recent trades, and liquidity.

**Set tax money aside.** After a sale, Tare suggests how much to move to a separate wallet you control. It keeps track of what you've reserved and paid across tax years.

**Practice first.** Switch to devnet for 1,000 test dollars and try the full flow. Tare pays the devnet fees.

## You stay in control

- Tare never holds your funds or your keys. You approve every transaction in your own wallet.
- Tax is never deducted automatically. A reserve is a suggestion, and moving it is your choice.
- Mainnet swaps are simulated before you sign, so trades that would fail are caught before they cost you a network fee.
- Your tax records are yours to export or delete at any time.

## Supported tax profiles

| Country | Cost basis | Holding period |
|---|---|---|
| United States | FIFO | Separate short-term and long-term rates |
| Germany | FIFO | Gains on assets held over a year are excluded |
| Australia | FIFO | Discount for assets held at least a year |
| India | FIFO | Not applicable |
| United Kingdom, Canada | Average cost | Not applicable |
| Nigeria, United Arab Emirates | FIFO or average cost | Not applicable |
| Anywhere else | FIFO or average cost | One custom rate |

Tare provides estimates in US dollars, not tax advice. Check your records with a tax professional before filing.

## What it costs

The tax review, wallet scans, and tax records are free.

On mainnet, Tare trades through [Vibed's terminal](https://vibed.cards) first, which charges **0.2%**. If Vibed has no quote, or you're trading outside its $1 to $10,000 purchase range, the swap goes through Jupiter and Tare charges **0.5%**. Fees are in USDC. The fee is shown in the quote, already included in the amounts you see, and only paid if the swap succeeds. You also pay Solana's network fee. Virtual cards have separate issuing and top-up fees, shown before you pay.

> **Status:** Mainnet trading, reserve transfers, and virtual cards are live and use real funds. On devnet, everything uses test funds, including test cards.

---

## Run it yourself

You need [Node.js](https://nodejs.org) 22.13 or later. No API keys are required.

```sh
git clone https://github.com/Akinbola247/tare.git
cd tare
npm ci
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. Tare creates its database in `data/` the first time it runs.

Without any keys you get live markets, quotes, wallet reviews, and tax records. These features need more setup:

| Feature | What to add to `.env.local` |
|---|---|
| Devnet trading | Nothing. Tare creates a devnet wallet at `data/devnet-treasury.json`. If automatic funding fails, send it devnet SOL from the [Solana faucet](https://faucet.solana.com). |
| Test virtual cards on devnet, and the card demo | `VIBED_API_KEY`, using a `vbd_test_` key from [Vibed](https://vibed.cards/developers) |
| Real virtual cards on mainnet | See [Virtual cards](docs/operations.md#virtual-cards) |
| More market requests | `JUPITER_API_KEY` from [Jupiter](https://developers.jup.ag/portal) |

To run the production build instead:

```sh
npm run build
npm start
```

Or with Docker:

```sh
docker build -t tare .
docker run --rm -p 3000:3000 -e APP_URL=http://localhost:3000 -v tare-data:/data tare
```

### Tests

```sh
npm run typecheck
npm run lint
npm test
```

Browser tests need Google Chrome, and use live market data and Solana devnet:

```sh
npx playwright install chrome   # skip this if Chrome is installed
npm run test:e2e
```

The card test is skipped without a Vibed test key, and devnet tests need a funded devnet wallet. To test a deployed site, set `BASE_URL`.

To simulate real mainnet swaps, including the fee, without signing or sending anything:

```sh
FEE_WALLET=<your wallet address> npm run check:mainnet
```

### How it's built

Tare is a [Next.js](https://nextjs.org) app with a SQLite database.

| Path | Contents |
|---|---|
| `src/lib/accounting.ts`, `src/lib/tax.ts` | Cost basis and country tax rules |
| `src/lib/swap.ts` | Mainnet swap transactions and Tare's fee |
| `src/lib/server/` | Solana history, market data, trading, reserves, and cards |
| `src/components/` | The interface |
| `tests/` | Unit and browser tests |

Mainnet swaps use Vibed's trading terminal, then [Jupiter](https://jup.ag). Market data comes from Jupiter, DexScreener, GeckoTerminal, CoinGecko, and DefiLlama. Devnet trades use Tare's own test tokens at live market prices. Tare doesn't need a custom smart contract.

## Deploy and operate

See [docs/operations.md](docs/operations.md) for deployment, going live on mainnet, backups, and usage totals.
