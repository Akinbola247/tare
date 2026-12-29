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
test("devnet trading, tax records, reserve transfer, and network switching", async ({ page, baseURL }) => {
  test.setTimeout(240000);
  await installWallet(page);
  const toggle = page.getByRole("group", { name: "Solana network" });
  try {
    await page.goto(`/app/trade/${SOL}`);
    await expect(toggle.getByRole("button", { name: "Devnet" })).toHaveAttribute("aria-pressed", "true");
    await connect(page);
    await page.getByRole("button", { name: "Set tax rate" }).click();
    await page.getByLabel("Country for tax estimates").selectOption("custom");
    await page.getByLabel("Estimated tax rate (%)").fill("20");
    await page.getByRole("button", { name: "Save settings" }).click();

    await page.getByRole("button", { name: "Get 1,000 tUSD" }).click();
    await expect(page.getByText("1,000 tUSD received on devnet.")).toBeVisible({ timeout: 60000 });

    await page.getByLabel("Amount to spend").fill("100");
    await page.getByRole("button", { name: "Get live quote" }).click();
    await expect(page.getByTestId("quote")).toContainText("Tare devnet");
    await page.getByRole("button", { name: "Review purchase" }).click();
    await expect(page.getByRole("dialog")).toContainText("Solana devnet");
    await page.getByRole("button", { name: "Approve in wallet" }).click();
    await expect(page.getByText("Trade confirmed")).toBeVisible({ timeout: 90000 });
    await expect(page.getByRole("link", { name: "View transaction" }).last()).toHaveAttribute("href", /cluster=devnet/);

    await page.getByRole("button", { name: "Sell", exact: true }).click();
    await page.getByRole("button", { name: "Sell all" }).click();
    await page.locator("summary").filter({ hasText: "Order settings" }).click();
    await page.getByLabel("Devnet price scenario").selectOption("20");
    await page.getByRole("button", { name: "Get live quote" }).click();
    await expect(page.getByTestId("quote")).toContainText("Left after setting aside tax");
    await page.getByRole("button", { name: "Review sale" }).click();
    await page.getByRole("button", { name: "Approve in wallet" }).click();
    await expect(page.getByText("Trade confirmed")).toBeVisible({ timeout: 90000 });

    const devnetHeaders = { "X-Tare-Network": "devnet" };
    const mainnetHeaders = { "X-Tare-Network": "mainnet" };
    const ledger = await (await page.request.get("/api/ledger", { headers: devnetHeaders })).json();
    expect(ledger.rows.filter((r: { kind: string }) => r.kind === "swap")).toHaveLength(2);
    const year = String(new Date().getUTCFullYear());
    expect(ledger.years[year].gain).toBeGreaterThan(0);

    await page.goto("/app/records");
    await expect(page.locator("tbody tr")).toHaveCount(3);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    expect((await download).suggestedFilename()).toBe("tare-devnet-records.csv");

    await page.goto("/app/reserves");
    const destination = Keypair.generate().publicKey.toBase58();
    await page.getByLabel("Destination wallet").fill(destination);
    await expect(page.getByRole("combobox", { name: /^Asset/ })).toHaveValue("USDC");
    await page.getByRole("button", { name: "Use suggested reserve amount" }).click();
    await page.getByRole("button", { name: "Review transfer" }).click();
    await page.getByRole("button", { name: "Approve in wallet" }).click();
    await expect(page.getByText("Tax reserve transfer confirmed.")).toBeVisible({ timeout: 60000 });

    await page.goto("/app/wallet");
    await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();
    await expect(page.locator("tbody")).toContainText("tUSD");

    const quoteResponse = await page.request.post("/api/quote", {
      headers: devnetHeaders, data: { mint: SOL, side: "buy", amount: "10" },
    });
    expect(quoteResponse.ok()).toBeTruthy();
    const quote = await quoteResponse.json();
    const mismatch = await page.request.post("/api/trade/build", {
      headers: mainnetHeaders, data: { id: quote.id },
    });
    expect([403, 409]).toContain(mismatch.status());

    await toggle.getByRole("button", { name: "Mainnet" }).click();
    await expect(toggle.getByRole("button", { name: "Mainnet" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("USDC and USDT", { exact: true })).toBeVisible();
    await expect(page.locator("tbody")).not.toContainText("tUSD");
    const mainnetLedger = await (await page.request.get("/api/ledger", { headers: mainnetHeaders })).json();
    expect(mainnetLedger.rows).toHaveLength(0);

    await page.reload();
    await expect(toggle.getByRole("button", { name: "Mainnet" })).toHaveAttribute("aria-pressed", "true");
    await page.goto(`/app/trade/${SOL}`);
    await page.getByLabel("Amount to spend").fill("10");
    await page.getByRole("button", { name: "Get live quote" }).click();
    await expect(page.getByRole("button", { name: "Review purchase" })).toBeDisabled();

    await toggle.getByRole("button", { name: "Devnet" }).click();
    await expect(page.getByRole("region", { name: "Devnet test funds" })).toBeVisible();
    await page.goto("/app/reserves");
    await expect(page.locator("section").filter({ has: page.getByRole("heading", { name: "Reserve transfers" }) }).locator("tbody")).toContainText("tUSD");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  } finally {
    await page.request.post("/api/account/delete", {
      data: { confirmation: "DELETE" },
      headers: { Origin: new URL(baseURL!).origin },
    });
  }
});
