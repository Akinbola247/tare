import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:3100";

// The app leaves browsers with this marker out of its usage totals.
const userAgent = (name: string) => `${devices[name].userAgent} TareTest`;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 120000,
  expect: { timeout: 30000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    channel: process.env.CI ? undefined : "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], userAgent: userAgent("Desktop Chrome"), channel: process.env.CI ? undefined : "chrome", viewport: { width: 1440, height: 1000 } } },
    { name: "mobile", use: { ...devices["iPhone 13"], userAgent: userAgent("iPhone 13"), browserName: "chromium", channel: process.env.CI ? undefined : "chrome" } },
  ],
  webServer: process.env.BASE_URL ? undefined : {
    command: "APP_URL=http://localhost:3100 npm run dev -- -p 3100 -H 127.0.0.1",
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120000,
  },
});
