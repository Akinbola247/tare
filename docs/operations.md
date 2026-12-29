# Operating Tare

| Site | Address | Configuration |
|---|---|---|
| Production | https://tare-solana.fly.dev | `fly.production.toml` |
| Staging | https://tare-solana-staging.fly.dev | `fly.toml` |

Each site is a separate [Fly.io](https://fly.io) application with its own database and secrets. Run one machine per site, because SQLite and live quotes are stored on that machine.

## Deploy

```sh
fly deploy --ha=false                               # staging
fly deploy --ha=false --config fly.production.toml  # production
```

To deploy your own copy, change `app`, `APP_URL`, and `FEE_WALLET` in the configuration file, then run `fly apps create <name>` first. If the site's address doesn't resolve after the first deploy, run `fly ips list`. When the list is empty, run `fly ips allocate-v4 --shared` and `fly ips allocate-v6`.

## Settings

Set secrets with `fly secrets set NAME=value --app <app>`. Other settings are in the Fly configuration file.

| Name | Secret | Purpose |
|---|---|---|
| `ENABLE_MAINNET_TRADING` | | `true` allows mainnet swaps, reserve transfers, and live card purchases |
| `FEE_WALLET` | | Wallet that receives Tare's swap fee. No fee is charged if empty |
| `FEE_BPS` | | Swap fee in hundredths of a percent, from 0 to 100. Defaults to 50 (0.5%) |
| `SOLANA_RPC_URL` | Yes | Dedicated mainnet connection |
| `SOLANA_DEVNET_RPC_URL` | Yes | Dedicated devnet connection |
| `JUPITER_API_KEY` | Yes | Used for quotes and trades. Market data also uses it when `JUPITER_RPS` is 5 or more |
| `JUPITER_RPS` | | Requests per second your Jupiter plan allows. Defaults to 1 |
| `VIBED_API_KEY` | Yes | `vbd_test_` key for test cards on devnet |
| `VIBED_LIVE_API_KEY` | Yes | `vbd_live_` key for real cards on mainnet |
| `SUPPORT_EMAIL` | | Shown to customers whose card payment needs a refund |
| `VIBED_WEBHOOK_SECRET` | Yes | Verifies card updates sent to `/api/webhooks/vibed` |
| `VIBED_TERMINAL_KEY` | | Trades through [Vibed's terminal](#vibeds-trading-terminal) first, then Jupiter |
| `DEVNET_TREASURY_KEY` | Yes | Base64-encoded devnet keypair that pays for test trades. Never use it for real funds |

## The swap fee

The fee is a USDC transfer inside the swap transaction, so it's only paid if the swap succeeds. On purchases it comes out of the USDC being spent. On sales it comes out of the USDC received.

A Solana wallet needs a USDC account before it can receive USDC. If the fee wallet doesn't have one, the first trade that pays a fee opens it. That trader pays a one-time cost of about 0.002 SOL, which is included in their estimated network fee and shown in the quote. To avoid this, send any amount of USDC on Solana mainnet to the fee wallet before launch.

## Vibed's trading terminal

With a terminal key, Tare trades through Vibed first and uses Jupiter if Vibed has no quote. Without one, everything goes through Jupiter.

1. Make sure the payout wallet has a USDC account. Vibed doesn't accept it otherwise. Sending it any amount of USDC on Solana mainnet opens the account.
2. At [vibed.cards/developers](https://vibed.cards/developers), open the **Terminal** tab. Set the name, the payout wallet, and a fee of 0.3%. Vibed adds 0.2%, so customers pay the same 0.5% as on Jupiter.
3. Save the key, which starts with `pk_term_`:

   ```sh
   fly secrets set VIBED_TERMINAL_KEY=... --app tare-solana
   ```

4. Get a quote with a connected wallet and check that it shows "Tare and Vibed fee". Then make one small purchase and one small sale.

## Go live on mainnet

1. Add a dedicated Solana connection as `SOLANA_RPC_URL`. The public one limits requests and isn't meant for production.
2. Add `JUPITER_API_KEY`. Without it, Jupiter starts refusing quotes after a few trades in quick succession.
3. Run `FEE_WALLET=<address> npm run check:mainnet`. Every line should say `PASS`. A `6001` error means the price moved, so run it again.
4. Set `ENABLE_MAINNET_TRADING = "true"` in the site's configuration file and deploy.
5. With a small amount of your own money, make one purchase, one sale, and one reserve transfer. Check that the fee arrives and the trades appear in your tax records.

To stop trading, set the value back to `false` and deploy.

## Virtual cards

Devnet always uses the test key and mainnet always uses the live key, so test and real cards can't mix. To turn on real cards:

1. Create a `vbd_live_` key at [vibed.cards/developers](https://vibed.cards/developers). Customers pay for their own cards, so no prepaid balance is needed.
2. In the same dashboard, set the webhook to `https://<your site>/api/webhooks/vibed`. Vibed shows its secret once.
3. Save the key, the webhook secret, and a support email:

   ```sh
   fly secrets set VIBED_LIVE_API_KEY=... VIBED_WEBHOOK_SECRET=... SUPPORT_EMAIL=... --app tare-solana
   ```

4. Press **Send test event** in the dashboard. It should report success.
5. Buy the cheapest online card with your own money and check that it loads, reveals its details, and freezes.

**Test cards are limited.** Vibed's test account holds 50 cards and can't close them one by one. The card demo reuses up to 10 of them. Each new test card that someone requests on devnet, and each run of `cards.spec.ts`, uses another. When none are left, Tare says so and the demo keeps working. To start over, delete every test card and restart the site:

```sh
curl -X POST https://vibed.cards/api/v1/sandbox/reset -H "Authorization: Bearer $VIBED_API_KEY"
fly apps restart tare-solana
```

Use a separate test key for each site you run, because Vibed's test system can lose changes when two sites use the same account at once.

**Refunds are manual.** If a customer pays and the card can't be loaded, or they send too little, Vibed puts their USDC in your Vibed balance, not back in their wallet. Tare tells the customer and logs `card_payment_needs_refund` with the payment ID. Find the payment in the Vibed dashboard, then send the USDC back to the customer.

## Monitoring and backups

`/api/health` checks that the app and database respond. `/api/status` reports backups, storage, recent errors, and the devnet wallet's balance.

Tare makes a verified database backup every six hours in the `backups` folder beside its database, and keeps each for seven days. Fly also takes daily snapshots of the volume.

To restore a backup, stop the app, move the current database and its `-wal` and `-shm` files aside, copy the backup into place, make sure the app's user owns it, and start the app.

## Usage totals

```sh
npm run usage           # production
npm run usage:staging   # staging
```

This shows daily counts of wallet reviews started, repeated on a later day, completed, and exported, plus record exports and confirmed reserve transfers. Tare stores only counts, with no wallet or IP addresses. Browser tests are left out.
