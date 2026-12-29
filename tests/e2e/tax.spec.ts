import { readFile } from "node:fs/promises";
import { createPrivateKey, sign } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { Keypair, VersionedTransaction } from "@solana/web3.js";

const SOL = "So11111111111111111111111111111111111111112";

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "tare-network", value: "devnet", url: baseURL! }]);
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

test("public 2026 wallet review works without signing in", async ({ page }) => {
  test.setTimeout(180000);
  const usage: string[] = [];
  page.on("request", r => { if (r.url().endsWith("/api/usage")) usage.push(r.postData() ?? ""); });
  await page.goto("/");
  const review = page.locator("#tax-review");
  await review.getByLabel("Solana mainnet wallet address").fill("invalid");
  await review.getByRole("button", { name: "Review my 2026 taxes" }).click();
  await expect(review.getByRole("alert")).toContainText("valid Solana");

  await review.getByLabel("Solana mainnet wallet address").fill(process.env.REVIEW_WALLET || "B9StWa8bZiJURAiCpV4YF5SV3rKktVtu2Hwsph6WTstd");
  await review.getByLabel("Short-term and income tax rate (%)").fill("24");
  await review.getByLabel("Long-term capital gains rate (%)").selectOption("15");
  await review.getByRole("button", { name: "Review my 2026 taxes" }).click();
  const results = page.getByTestId("tax-review-results");
  await expect(results).toBeVisible({ timeout: 120000 });
  if (await review.getByRole("button", { name: "Pause review" }).isVisible()) {
    await review.getByRole("button", { name: "Pause review" }).click();
  }
  await expect(review.getByRole("button", { name: "Review my 2026 taxes" })).toBeEnabled({ timeout: 120000 });
  await expect(results.locator("tbody tr").first()).toBeVisible();
  await expect(results).toContainText("Short-term gain / loss");
  const download = page.waitForEvent("download");
  await results.getByRole("button", { name: "Download CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("tare-2026-tax-review.csv");
  await expect.poll(() => usage).toContain('{"event":"review_exported"}');
  expect(usage.filter(u => u === '{"event":"review_started"}')).toHaveLength(1);
  // Usage reports contain only an event name, never the wallet being reviewed.
  for (const u of usage) expect(Object.keys(JSON.parse(u))).toEqual(["event"]);
  const content = await readFile((await file.path())!, "utf8");
  expect(content).toContain("Acquisition dates UTC");
  expect(content.split("\r\n").length).toBeGreaterThan(1);

  await results.getByRole("button", { name: /^(Review|Edit)$/ }).first().click();
  await expect(page.getByRole("dialog", { name: "Review transaction" })).toBeVisible();
  await page.getByRole("dialog").getByRole("spinbutton").fill("12.34");
  await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).click();
  await expect(results).toContainText("$12.34");

  await review.getByLabel("Country for tax estimates").selectOption("AE");
  await expect(results.locator(".stat").filter({ hasText: "Estimated tax" }).locator("strong")).toHaveText("$0.00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await review.screenshot({ path: `test-results/screens/${test.info().project.name}-tax-review.png` });
  await results.getByRole("button", { name: "Clear review" }).click();
  await expect(results).toHaveCount(0);
});

test("US profile connects a devnet sale to reserve and virtual card", async ({ page, baseURL }) => {
  test.setTimeout(240000);
  await installWallet(page);
  try {
    await page.goto(`/app/trade/${SOL}`);
    await connect(page);
    await page.getByRole("button", { name: "Set tax rate" }).click();
    await expect(page.getByLabel("Country for tax estimates")).toHaveValue("US");
    await expect(page.getByLabel("Cost basis method")).toHaveValue("fifo");
    await page.getByLabel("Short-term and income tax rate (%)").fill("24");
    await page.getByLabel("Long-term capital gains rate (%)").selectOption("15");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("button", { name: "US tax profile" })).toBeVisible();

    await page.getByRole("button", { name: "Get 1,000 tUSD" }).click();
    await expect(page.getByText("1,000 tUSD received on devnet.")).toBeVisible({ timeout: 60000 });
    await page.getByLabel("Amount to spend").fill("100");
    await page.getByRole("button", { name: "Get live quote" }).click();
    await page.getByRole("button", { name: "Review purchase" }).click();
    await page.getByRole("button", { name: "Approve in wallet" }).click();
    await expect(page.getByText("Trade confirmed")).toBeVisible({ timeout: 90000 });
    await expect(page.getByRole("region", { name: "After your sale" })).toHaveCount(0);

    await page.getByRole("button", { name: "Sell", exact: true }).click();
    await page.getByRole("button", { name: "Sell all" }).click();
    await page.locator("summary").filter({ hasText: "Order settings" }).click();
    await page.getByLabel("Devnet price scenario").selectOption("20");
    await page.getByRole("button", { name: "Get live quote" }).click();
    await expect(page.getByTestId("quote")).toContainText("Short-term gain / loss");
    await page.getByRole("button", { name: "Review sale" }).click();
    await page.getByRole("button", { name: "Approve in wallet" }).click();

    const after = page.getByRole("region", { name: "After your sale" });
    await expect(after).toBeVisible({ timeout: 90000 });
    const reserveInput = after.getByLabel("Amount to reserve (tUSD)");
    await expect(reserveInput).toBeVisible({ timeout: 60000 });
    const full = Number(await reserveInput.inputValue());
    expect(full).toBeGreaterThan(0);
    const destination = Keypair.generate().publicKey.toBase58();
    await after.getByLabel("Reserve wallet").fill(destination);
    await reserveInput.fill((full / 2).toFixed(2));
    await after.getByRole("button", { name: "Review reserve transfer" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve in wallet" }).click();
    await expect(after.getByText("Tax reserve transfer confirmed.")).toBeVisible({ timeout: 60000 });
    await expect(after.getByTestId("available-to-spend")).toHaveText(/^\$[\d,]+\.\d{2}$/);
    await expect(after.locator(".row").filter({ hasText: "Already in your tax reserve" })).toContainText(`$${(full / 2).toFixed(2)}`);
    await after.screenshot({ path: `test-results/screens/${test.info().project.name}-post-sale.png` });

    await after.getByRole("link", { name: "Fund a virtual card" }).click();
    await expect(page.getByRole("heading", { name: "Get a virtual card" })).toBeVisible();
    await expect(page.locator(".row").filter({ hasText: "Already in your tax reserve" })).toContainText(`$${(full / 2).toFixed(2)}`);

    await page.goto("/app/reserves");
    await expect(page.getByLabel("Destination wallet")).toHaveValue(destination);
    await expect(page.getByRole("combobox", { name: /^Asset/ })).toHaveValue("USDC");
    const remaining = Number(await page.getByRole("textbox", { name: "Amount", exact: true }).inputValue());
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(full);

    await page.getByRole("button", { name: "Record tax paid" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save payment" }).click();
    await expect(page.locator(".dark-stat strong")).toHaveText("$0.00");

    await page.goto("/app/records");
    await expect(page.getByRole("heading", { name: "United States tax breakdown" })).toBeVisible();
    await page.goto("/app/reserves");
    await page.getByRole("group", { name: "Solana network" }).getByRole("button", { name: "Mainnet" }).click();
    await expect(page.getByRole("combobox", { name: /^Asset/ })).toHaveValue("USDC");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  } finally {
    await page.request.post("/api/account/delete", {
      data: { confirmation: "DELETE" },
      headers: { Origin: new URL(baseURL!).origin },
    });
  }
});

test("usage totals count completed and returning reviews", async ({ page }) => {
  const usage: string[] = [];
  page.on("request", r => { if (r.url().endsWith("/api/usage")) usage.push(JSON.parse(r.postData() ?? "{}").event); });
  // A new address has no history, so its review completes straight away.
  const wallet = Keypair.generate().publicKey.toBase58();
  await page.goto("/");
  const review = page.locator("#tax-review");
  const button = review.getByRole("button", { name: "Review my 2026 taxes" });
  await review.getByLabel("Solana mainnet wallet address").fill(wallet);
  await button.click();
  await expect.poll(() => usage, { timeout: 60000 }).toEqual(["review_started", "review_completed"]);

  await expect(button).toBeEnabled();
  await page.evaluate(() => localStorage.setItem("tare-review-last-day", "2026-01-01"));
  await button.click();
  await expect.poll(() => usage, { timeout: 60000 }).toEqual(
    ["review_started", "review_completed", "review_started", "review_returned", "review_completed"]);
});
