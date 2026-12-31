import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";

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

const SCREENS = [
  "compression", "shard", "math", "scorecard", "report",
  "verify", "fingerprint", "health", "learn",
];

test("every screen opens visible, no overflow, axe clean, keyboard tabs work", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/");
  await page.waitForTimeout(2200);
  await expect(page.locator(".intro-curtain")).toHaveCount(0);
  for (const s of SCREENS) {
    await page.click(`#tab-${s}`);
    await page.waitForTimeout(1150);
    const info = await page.evaluate((id) => {
      const p = document.getElementById(`screen-${id}`) as HTMLElement;
      return {
        hidden: p.hidden,
        opacity: Number(getComputedStyle(p).opacity),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    }, s);
    expect(info.hidden, s).toBe(false);
    await expect.poll(async () => page.evaluate((id) =>
      Number(getComputedStyle(document.getElementById(`screen-${id}`) as HTMLElement).opacity), s),
      { timeout: 3000 }).toBeGreaterThan(0.9);
    expect(info.overflow, s).toBeLessThanOrEqual(1);
    const axe = await new AxeBuilder({ page }).include(`#screen-${s}`).analyze();
    const serious = axe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious.map((v) => `${v.id} ${JSON.stringify(v.nodes.map((n) => n.html))}`), `${s} axe`).toEqual([]);
  }
  await page.focus("#tab-compression");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-shard")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#tab-shard")).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.locator("#tab-learn")).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("real files: empty, 1 byte, Urdu name, XSS name; malformed verify fails cleanly", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/");
  await page.waitForTimeout(2200);
  await page.click("#tab-verify");
  await page.setInputFiles("#verify-input", {
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"format":"verishard-report","version":1}'),
  });
  await expect(page.locator("#verify-result")).toContainText("incomplete or damaged");
  await page.click("#tab-compression");
  await page.setInputFiles("#compression-input", [
    { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
    { name: "one.bin", mimeType: "application/octet-stream", buffer: Buffer.from([7]) },
    { name: "اردو-فائل.txt", mimeType: "text/plain", buffer: Buffer.from("سلام ".repeat(300)) },
    { name: "<img src=x onerror=alert(1)>.txt", mimeType: "text/plain", buffer: Buffer.from("hello ".repeat(200)) },
  ]);
  await expect(page.locator("#compression-results")).toContainText("اردو-فائل.txt", { timeout: 60_000 });
  await expect(page.locator("#compression-results")).toContainText("onerror");
  await expect(page.locator("#compression-results img")).toHaveCount(0);
  await page.click("#clear-compression");
  await expect(page.locator("#compression-results")).toContainText("No files tested yet");
  expect(errors).toEqual([]);
});

test("drill cannot be cheated by resetting nodes; price syncs both ways", async ({ page }) => {
  await page.goto("/");
  await page.waitForTimeout(2200);
  await page.setInputFiles("#shard-input", "screenshots/ui6-desktop.png");
  await expect(page.locator("#cr-usable")).toContainText("10 / 10", { timeout: 60_000 });
  await page.click("#tab-shard");
  await page.click("#start-drill");
  await page.click("#reset-nodes");
  await page.click("#recover");
  await expect(page.locator("#drill-timer")).toContainText("Drill cancelled", { timeout: 30_000 });
  await page.click("#tab-math");
  await page.fill("#price-per-gb", "0.05");
  await expect(page.locator("#price-val")).toContainText("$0.050");
  await expect(page.locator("#math-results")).toContainText("Monthly cost");
});

test("mobile 360 reduced motion: visible, no overflow, no intro", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/");
  await page.waitForTimeout(900);
  await expect(page.locator(".intro-curtain")).toHaveCount(0);
  for (const s of SCREENS) {
    await page.click(`#tab-${s}`);
    await page.waitForTimeout(150);
    const info = await page.evaluate((id) => {
      const p = document.getElementById(`screen-${id}`) as HTMLElement;
      return {
        opacity: Number(getComputedStyle(p).opacity),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    }, s);
    expect(info.opacity, s).toBe(1);
    expect(info.overflow, s).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
