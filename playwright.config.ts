import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  use: {
    baseURL: "https://verishard.test",
    viewport: { width: 1440, height: 900 },
    launchOptions: process.env.PW_CHROME
      ? {
          executablePath: process.env.PW_CHROME,
          args: ["--no-sandbox", "--no-proxy-server"],
        }
      : {},
  },
});
