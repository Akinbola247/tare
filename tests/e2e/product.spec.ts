import { createPrivateKey, sign } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { Keypair, VersionedTransaction } from "@solana/web3.js";

const SOL = "So11111111111111111111111111111111111111112";

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "tare-network", value: "mainnet", url: baseURL! }]);
});

async function installWallet(page: Page) {
  const keypair = Keypair.generate();
  const address = keypair.publicKey.toBase58();
  await page.exposeFunction("__tareSignMessage", (bytes: number[]) => {
    return Array.from(signMessage(keypair, Uint8Array.from(bytes)));
  });
  await page.exposeFunction("__tareSignTransaction", (bytes: number[]) => {
    const tx = VersionedTransaction.deserialize(Uint8Array.from(bytes));
    tx.sign([keypair]);
    return Array.from(tx.serialize());
  });
  await page.addInitScript(({ address, publicKey }) => {
    const w = window as unknown as Record<string, unknown>;
    const account = { address, publicKey: new Uint8Array(publicKey), chains: ["solana:mainnet", "solana:devnet"], features: [] };
    const wallet = {
      version: "1.0.0", name: "Test Wallet", chains: account.chains, accounts: [account],
      features: {
        "standard:connect": { connect: async () => ({ accounts: [account] }) },
        "standard:disconnect": { disconnect: async () => {} },
        "solana:signMessage": { signMessage: async ({ message }: { message: Uint8Array }) => [{
          signature: new Uint8Array(await (w.__tareSignMessage as (b: number[]) => Promise<number[]>)(Array.from(message))),
        }] },
        "solana:signTransaction": { signTransaction: async ({ transaction }: { transaction: Uint8Array }) => [{
          signedTransaction: new Uint8Array(await (w.__tareSignTransaction as (b: number[]) => Promise<number[]>)(Array.from(transaction))),
        }] },
      },
    };
    const register = (api: { register: (wallet: unknown) => void }) => api.register(wallet);
    window.addEventListener("wallet-standard:app-ready", e => register((e as CustomEvent).detail));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
  }, { address, publicKey: Array.from(keypair.publicKey.toBytes()) });
  return keypair;
}

function signMessage(keypair: Keypair, message: Uint8Array) {
    const prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const key = createPrivateKey({ key: Buffer.concat([prefix, Buffer.from(keypair.secretKey.slice(0, 32))]), format: "der", type: "pkcs8" });
  return sign(null, message, key);
}

async function connect(page: Page) {
  await page.locator(".topbar").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function tryTestCard(page: Page) {
  const demo = page.getByRole("region", { name: "Virtual card demo" });
  await expect(demo.getByTestId("demo-balance")).toHaveText(/^\$6,9\d\d\.\d{2}$/);
  await demo.getByRole("button", { name: "Load a test card" }).click();
  await expect(demo.getByText(/Ending in \d{4}/)).toBeVisible();
  const loaded = await demo.getByTestId("demo-balance").innerText();
  await demo.getByRole("button", { name: "Spend the tax money too" }).click();
  await expect(demo.getByRole("status")).toContainText("was never on the card");
  await expect(demo.getByTestId("demo-balance")).toHaveText(loaded);
  await demo.getByRole("button", { name: /Buy a coffee/ }).click();
  await expect(demo.getByRole("status")).toContainText("Approved");
  await expect(demo.getByTestId("demo-balance")).not.toHaveText(loaded);
  await demo.getByRole("button", { name: "Freeze card", exact: true }).click();
  await expect(demo.getByRole("button", { name: "Unfreeze card" })).toBeEnabled();
  await demo.getByRole("button", { name: /Book a flight/ }).click();
  await expect(demo.getByRole("status")).toContainText("the card is frozen");
  const overflow = await demo.evaluate(e => Math.max(e.scrollWidth - e.clientWidth, document.documentElement.scrollWidth - window.innerWidth));
  expect(overflow).toBeLessThanOrEqual(1);
}

test("landing page leads to a test card anyone can try", async ({ page }) => {
  test.skip(!(await (await page.request.get("/api/session")).json()).cards.devnet, "Requires a Vibed test key.");
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Know what");
  await page.locator(".hero").getByRole("button", { name: "Try an example" }).click();
  await page.getByRole("link", { name: "Try it on a test card" }).click();
  await expect(page.getByRole("button", { name: "Load a test card" })).toBeInViewport();
  await tryTestCard(page);
  await page.getByRole("tab", { name: "Tokenized stocks" }).click();
  await expect(page.locator(".landing-market tbody tr").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("the card page offers a test card before a wallet is connected", async ({ page }) => {
  test.skip(!(await (await page.request.get("/api/session")).json()).cards.devnet, "Requires a Vibed test key.");
  await page.goto("/app/cards");
  await expect(page.getByRole("heading", { name: "Try it without a wallet" })).toBeVisible();
  await tryTestCard(page);
  const forged = await page.request.post("/api/demo/action", { data: { token: "made-up", action: "freeze" } });
  expect(forged.status()).toBe(410);
});

test("the example shows a finished review and a picture to share", async ({ page }) => {
  const usage: string[] = [];
  page.on("request", r => { if (r.url().endsWith("/api/usage")) usage.push(r.url()); });
  await page.goto("/");
  await page.locator(".hero").getByRole("button", { name: "Try an example" }).click();
  const results = page.getByTestId("tax-review-results");
  await expect(results).toContainText("Made-up trades");
  await expect(page.getByTestId("review-safe")).toHaveText("$7,188.75");
  await expect(page.getByTestId("review-safe")).toBeInViewport();
  await expect(results.locator('a[href*="explorer"]')).toHaveCount(0);

  await results.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByLabel("Transfer classification").selectOption("airdrop");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("review-safe")).toHaveText("$7,148.43");

  await results.getByRole("button", { name: "Share picture" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download picture" }).click();
  expect((await download).suggestedFilename()).toBe("tare-2026-review.png");
  await page.keyboard.press("Escape");
  await results.getByRole("button", { name: "Clear review" }).click();
  await expect(page.getByLabel("Short-term and income tax rate (%)")).toHaveValue("");
  expect(usage).toEqual([]);

  await page.goto("/?example");
  await expect(page.getByTestId("review-safe")).toBeInViewport();
});

test("markets, search, charts, and live trading quotes", async ({ page }) => {
  await page.goto("/app/markets");
  await expect(page.locator(".market-table tbody tr").first()).toBeVisible();
  await page.getByRole("button", { name: "Tokenized stocks", exact: true }).click();
  await expect(page.locator(".market-table tbody tr").first()).toBeVisible();
  await page.getByLabel("Search tokens").fill("JUP");
  await page.getByRole("button", { name: "All markets", exact: true }).click();
  await page.locator('.market-table a.token-link[href="/app/trade/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]').click();
  await expect(page).toHaveURL(/\/app\/trade\//);
  await expect(page.locator(".chart canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "Candles", exact: true }).click();
  await expect(page.locator(".chart canvas").first()).toBeVisible();
  await page.getByLabel("Amount to spend").fill("10");
  await page.getByRole("button", { name: "Get live quote" }).click();
  await expect(page.getByTestId("quote")).toContainText("Minimum received");
  await page.locator(".order-panel").getByRole("button", { name: "Sell", exact: true }).click();
  await page.getByLabel("Amount to sell").fill("10");
  await page.getByLabel("Estimated tax rate (%)").fill("20");
  await page.getByLabel("Original cost override (USD, optional)").fill("1");
  await page.getByRole("button", { name: "Get live quote" }).click();
  await expect(page.getByTestId("quote")).toContainText("Left after setting aside tax");
  await page.getByRole("tab", { name: "Liquidity pools" }).click();
  await expect(page.getByRole("tabpanel").locator("tbody tr").first()).toBeVisible();
});

test("a connected wallet trades through Vibed when its terminal is connected", async ({ page }) => {
  await installWallet(page);
  await page.goto(`/app/trade/${SOL}`);
  await connect(page);
  const { vibedTrading } = await (await page.request.get("/api/session")).json();
  test.skip(!vibedTrading, "This site has no Vibed terminal key.");
  const quoted = () => page.waitForResponse(r => r.url().endsWith("/api/quote") && r.ok()).then(r => r.json());
  await page.getByLabel("Amount to spend").fill("25");
  const purchase = quoted();
  await page.getByRole("button", { name: "Get live quote" }).click();
  expect((await purchase).provider).toBe("vibed");
  await expect(page.getByTestId("quote")).toContainText("Tare and Vibed fee");
  await page.locator(".order-panel").getByRole("button", { name: "Sell", exact: true }).click();
  await page.getByLabel("Amount to sell").fill("0.1");
  const sale = quoted();
  await page.getByRole("button", { name: "Get live quote" }).click();
  expect((await sale).provider).toBe("vibed");
});

test("public wallet scan reads Solana balances", async ({ page }) => {
  await page.goto("/app/wallet");
  await page.getByLabel("Solana wallet address").fill("invalid");
  await page.getByRole("button", { name: "Scan wallet" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("valid Solana");
  await page.getByLabel("Solana wallet address").fill("FDYyAvtqbwUsCweJTQ2L2fUfmG6utbXUiedBPBKBywcL");
  await page.getByRole("button", { name: "Scan wallet" }).click();
  await expect(page.getByRole("heading", { name: "Holdings" })).toBeVisible({ timeout: 60000 });
  await expect(page.locator("tbody").first()).toContainText("USDC");
  await expect(page.getByRole("heading", { name: "Recent wallet activity" })).toBeVisible();
});

test("wallet sign-in persists settings and watchlist and signs out", async ({ page }) => {
  const key = await installWallet(page);
  await page.goto("/app/markets");
  await connect(page);
  await page.getByRole("button", { name: "Set tax rate" }).click();
    await page.getByLabel("Country for tax estimates").selectOption("custom");
  await page.getByLabel("Estimated tax rate (%)").fill("24");
  await page.getByLabel("Cost basis method").selectOption("fifo");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("button", { name: "Tax rate 24%" })).toBeVisible();

  await page.goto(`/app/trade/${SOL}`);
  await page.locator(".chart-panel").getByRole("button", { name: "Add SOL to watchlist" }).click();
  await expect(page.locator(".chart-panel").getByRole("button", { name: "Remove SOL from watchlist" })).toBeVisible();
  await page.goto("/app/watchlist");
  await expect(page.locator(`.market-table a.token-link[href="/app/trade/${SOL}"]`)).toBeVisible();
  await page.reload();
  await expect(page.locator(`.market-table a.token-link[href="/app/trade/${SOL}"]`)).toBeVisible();

  await page.goto("/app/records");
  await page.getByRole("button", { name: "Import history" }).click();
  await expect(page.getByText("Wallet history imported")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toBe("tare-mainnet-records.csv");

  await page.goto("/app/cards");
  await page.goto("/app/cards");
  await expect(page.getByRole("heading", { name: "Get a virtual card" })).toBeVisible();
  await expect(page.getByText("One-time issuance fee")).toBeVisible();

  await page.goto("/app/reserves");
  await page.getByRole("group", { name: "Solana network" }).getByRole("button", { name: "Devnet" }).click();
  await expect(page.getByRole("heading", { name: "Move money to your reserve" })).toBeVisible();
  await expect(page.getByText("Devnet SOL balance")).toBeVisible();
  const destination = Keypair.generate().publicKey.toBase58();
  const mainnet = { "X-Tare-Network": "mainnet" };
  const reserve = await page.request.post("/api/reserves/build", {
    headers: mainnet,
    data: { cluster: "mainnet", destination, asset: "SOL", amount: "0.01" },
  });
  // Where trading is on, the empty test wallet is refused for its balance instead.
  const { tradingEnabled } = await (await page.request.get("/api/session")).json();
  expect(reserve.status()).toBe(tradingEnabled ? 400 : 403);

  const quote = await page.request.post("/api/quote", { headers: mainnet, data: { mint: SOL, side: "buy", amount: "10" } });
  expect(quote.ok()).toBeTruthy();
  const q = await quote.json();
  const build = await page.request.post("/api/trade/build", { headers: mainnet, data: { id: q.id } });
  expect(build.status()).toBe(tradingEnabled ? 400 : 403);

  await page.goto("/app/wallet");
  await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();
  const session = await (await page.request.get("/api/session")).json();
  expect(session.wallet).toBe(key.publicKey.toBase58());

  await page.getByRole("button", { name: "Tax rate 24%" }).click();
  await page.getByRole("button", { name: "Delete my data" }).click();
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await page.getByRole("button", { name: "Delete my data" }).last().click();
  await expect(page).toHaveURL(/\/$/);
  expect((await (await page.request.get("/api/session")).json()).wallet).toBeNull();
});

test("API rejects unauthorized and invalid requests", async ({ page, request }) => {
  expect((await request.get("/api/ledger")).status()).toBe(401);
  expect((await request.get("/api/export")).status()).toBe(401);
  expect((await request.get("/api/wallet?address=invalid")).status()).toBe(400);
  const key = Keypair.generate();
  const challenge = await (await request.post("/api/auth/challenge", { data: { wallet: key.publicKey.toBase58() } })).json();
  const invalid = await request.post("/api/auth/verify", { data: { id: challenge.id, signature: Buffer.alloc(64).toString("base64") } });
  expect(invalid.status()).toBe(401);
  const cross = await request.post("/api/auth/logout", { headers: { origin: "https://example.com" }, data: {} });
  expect(cross.status()).toBe(403);

  await installWallet(page);
  await page.goto("/app/markets");
  await connect(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator(".topbar").getByRole("button", { name: "Connect wallet" })).toBeVisible();
});

test("all pages fit the viewport", async ({ page }, info) => {
  for (const path of ["/", "/app/markets", `/app/trade/${SOL}`, "/app/wallet", "/app/records", "/app/watchlist", "/app/reserves", "/app/cards", "/privacy"]) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `Horizontal overflow on ${path}`).toBeLessThanOrEqual(1);
    const name = path === "/" ? "landing" : path.split("/")[2];
    await page.screenshot({ path: `test-results/screens/${info.project.name}-${name}.png`, fullPage: true });
  }
});
