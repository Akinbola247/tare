# Tare

Tare is a non-custodial Solana trading application that shows fees, cost basis, and estimated taxes. Users approve every transaction in their own wallet. Tare does not deduct taxes automatically.

Production: https://tare-solana.fly.dev

Staging: https://tare-solana-staging.fly.dev

## Features

- Live Solana markets across major assets, trending and new tokens, memecoins, stablecoins, DeFi, liquid staking, tokenized stocks, and real-world assets.
- Token search, historical charts, recent trades, and liquidity pools.
- Live Jupiter quotes and optional Vibed trading.
- Public wallet scanning, signed wallet authentication, and persistent watchlists.
- Free public mainnet wallet tax review on the landing page, without signing in, including CSV export.
- Country tax profiles, including US FIFO with separate short-term and long-term gains, plus a custom rate.
- Imported transaction history, average or FIFO cost basis, transfer labels, and CSV export.
- Optional tax reserve transfers to a separate wallet, with remaining amounts tracked across tax years.
- Post-sale steps to reserve money for taxes and optionally fund a virtual card with the remaining amount.
- Vibed virtual cards and customer-paid top-ups.

Market data comes from Jupiter, DexScreener, GeckoTerminal, CoinGecko, and DefiLlama. No sample market or wallet data is used.

## Local development

Use Node.js 22.13 or later.

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000.

## Tests

```sh
npm run typecheck
npm run lint
npm test
npx playwright install chrome
npm run test:e2e
```

Run browser tests against a deployment with:

```sh
BASE_URL=https://tare-solana-staging.fly.dev npm run test:e2e
```

The browser tests use live public data and a newly generated wallet for authentication.

## Deployment

The staging application runs on Fly.io with a persistent SQLite volume. Use a single machine because SQLite and quote storage are local to that machine.

```sh
fly deploy --ha=false                               # staging
fly deploy --ha=false --config fly.production.toml  # production
```

Production is a separate application with its own database and secrets. Its mainnet transactions are also disabled until the steps in "Preparing for mainnet" are complete.

Configure optional integrations as Fly secrets:

```sh
fly secrets set VIBED_API_KEY=vbd_test_... --app tare-solana-staging
fly secrets set VIBED_TERMINAL_KEY=... --app tare-solana-staging
```

Create Vibed credentials at https://vibed.cards/developers. The webhook endpoint is `/api/webhooks/vibed`.

`ENABLE_MAINNET_TRADING` is `false` for staging. This disables mainnet trades, mainnet reserve transfers, and live virtual card purchases while keeping live market data and quotes available.

Tare uses existing Solana programs and does not require a custom smart contract.

## Devnet and mainnet

Use the Devnet / Mainnet switch in the top bar to change networks. Staging opens on devnet by default. The choice is saved in the browser.

On devnet, signed-in users can receive 1,000 Tare test dollars (tUSD), buy and sell devnet SPL tokens, review separate tax records, and transfer test dollars to a reserve wallet. Devnet prices follow live market prices, with optional price scenarios for testing gains and losses. Tare sponsors devnet transaction fees. These test tokens have no monetary value.

Devnet trades use Tare's own test tokens and the standard Solana token program. Mainnet trades use Jupiter or Vibed. Switching to mainnet does not enable mainnet transactions while `ENABLE_MAINNET_TRADING=false`.

Set `DEVNET_TREASURY_KEY` to a base64-encoded Solana keypair used only on devnet, and fund its public address with devnet SOL. If unset, Tare creates a devnet key beside its SQLite database. Never reuse this key for mainnet funds.

## Operations

The deployment keeps one machine running. Fly takes daily snapshots of the persistent volume and retains them for seven days. Tare also creates a verified SQLite backup every six hours in the `backups` directory beside its database and retains local backups for seven days.

`/api/health` checks that the application and database respond. `/api/status` reports backup status, storage, recent server errors, and devnet funding.

To restore a local backup, stop the application, move the existing database and its `-wal` and `-shm` files aside, copy the chosen backup to the database path, ensure the application user owns it, and restart the application.

### Usage totals

Run `npm run usage` for production or `npm run usage:staging` for staging to see daily totals: wallet reviews started, returned to on a later day, completed, and exported, plus record exports and confirmed reserve transfers. Tare stores only counts, with no wallet addresses or IP addresses. Browser tests are left out.

### Preparing for mainnet

1. Create a Vibed terminal with a payout wallet that has an active mainnet USDC account, and configure `VIBED_TERMINAL_KEY`.
2. Set the webhook URL to `https://<your-domain>/api/webhooks/vibed` in the Vibed dashboard and configure `VIBED_WEBHOOK_SECRET`.
3. Configure dedicated Solana RPC endpoints and a Jupiter API key.
4. After approving the launch, configure a live Vibed card key and set `ENABLE_MAINNET_TRADING=true`.
5. Verify a small mainnet purchase, sale, reserve transfer, and virtual card payment.
