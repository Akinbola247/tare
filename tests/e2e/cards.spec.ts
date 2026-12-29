import { createPrivateKey, sign } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { Keypair, VersionedTransaction } from "@solana/web3.js";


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
test("test virtual card issuance, top-up, freezing, and unfreezing", async ({ page, baseURL }) => {
  const session = await (await page.request.get("/api/session")).json();
  test.skip(!session.cards.devnet, "Requires a Vibed test key.");

  await page.context().addCookies([{ name: "tare-network", value: "devnet", url: baseURL! }]);
  await installWallet(page);
  try {
    await page.goto("/app/cards");
    await connect(page);
    await expect(page.getByText("These are test cards with test funds.")).toBeVisible();

    await expect(page.getByRole("region", { name: "Safe to spend" })).toContainText("Set your tax rate");
    await page.getByLabel("Amount to load (USD)").fill("10");
    await page.getByRole("button", { name: "Review payment" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Create payment" }).click();
    await page.getByRole("button", { name: "Pay with test funds" }).click();
    const card = page.locator(".bankcard");
    await expect(card).toBeVisible();
    await expect(card.locator(".card-balance")).toHaveText(/\$10\.00/);

    await page.getByRole("button", { name: "Add money", exact: true }).click();
    await page.getByLabel("Amount to load (USD)").fill("5");
    await page.getByRole("button", { name: "Review payment" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Create payment" }).click();
    await page.getByRole("button", { name: "Pay with test funds" }).click();
    await expect(card.locator(".card-balance")).toHaveText(/\$15\.00/);

    await page.getByRole("button", { name: "Freeze", exact: true }).click();
    await expect(card).toContainText("Frozen");
    await page.getByRole("button", { name: "Unfreeze", exact: true }).click();
    await expect(page.getByRole("button", { name: "Freeze", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Transactions", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Virtual card transactions");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(card.locator(".card-balance")).toHaveText(/\$15\.00/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  } finally {
    await page.request.post("/api/account/delete", {
      data: { confirmation: "DELETE" },
      headers: { Origin: new URL(baseURL!).origin },
    });
  }
});
