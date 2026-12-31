import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

/** Serve the production build through route fulfilment (secure context,
 * so WebCrypto works) and drive the real UI with real files. */
test.beforeEach(async ({ context }) => {
  const root = path.join(process.cwd(), "dist");
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".wasm": "application/wasm",
    ".png": "image/png",
  };
  await context.route("https://verishard.test/**", async (route) => {
    const url = new URL(route.request().url());
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/") rel = "/index.html";
    const file = path.join(root, rel);
    if (!file.startsWith(root) || !fs.existsSync(file)) {
      await route.fulfill({ status: 404, body: "not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: types[path.extname(file)] || "application/octet-stream",
      body: fs.readFileSync(file),
    });
  });
});

test("control room: kill, alarm, recover stay in sync on a real file", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/");
  await page.waitForTimeout(2400);
  await expect(page.locator("#cr-status")).toContainText("IDLE");

  await page.setInputFiles("#shard-input", "screenshots/ui6-desktop.png");
  await expect(page.locator("#cr-usable")).toContainText("10 / 10", {
    timeout: 60_000,
  });
  await expect(page.locator("#cr-score")).toContainText("100 / 100");
  await expect(page.locator("#cr-status")).toContainText("RUNNING");

  await page.click('[data-map-node="6"]');
  await page.click('[data-pop="lost"]');
  await expect(page.locator("#cr-usable")).toContainText("9 / 10");
  await expect(page.locator("#cr-score")).toContainText("90 / 100");

  await page.click("#cr-kill4");
  await expect(page.locator("#cr-status")).toContainText("AT RISK");
  await expect(page.locator("#cr-alarm")).toBeVisible();

  await page.click("#cr-kill5");
  await expect(page.locator("#cr-status")).toContainText("STOPPED");
  await page.click("#cr-recover");
  await expect(page.locator("#batch-list")).toContainText("FAILED", {
    timeout: 30_000,
  });

  await page.click("#cr-reset");
  await page.click("#cr-kill4");
  await page.click("#cr-recover");
  await expect(page.locator("#recover-result")).toContainText(
    "Recovery succeeded",
    { timeout: 30_000 },
  );
  await expect(page.locator("#cr-attempts")).toContainText("1 / 2");
  expect(errors).toEqual([]);
});

test("no horizontal overflow, axe has no serious violations", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForTimeout(2400);
  const overflow = await page.evaluate(() => ({
    inner: window.innerWidth,
    scrollW: document.documentElement.scrollWidth,
  }));
  expect(overflow.scrollW).toBeLessThanOrEqual(overflow.inner + 1);
  const axeSource = fs.readFileSync("node_modules/axe-core/axe.min.js", "utf8");
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: () => Promise<{ violations: { id: string; impact: string }[] }>;
        };
      }
    ).axe;
    const result = await axe.run();
    return result.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.impact}:${v.id}`);
  });
  expect(violations).toEqual([]);
});
