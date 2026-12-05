import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("aicanvas-theme", "dark"));
});

test("chat, canvas pins, attachments, and reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("composer")).toBeVisible();
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();

  await page.getByTestId("composer").fill(
    "Look at src/auth.ts and this pattern https://example.com/login-patterns — how should login work?",
  );
  await page.getByTestId("send").click();

  const sentence = page.getByText("The session token should be checked before the profile lookup.");
  await expect(sentence.first()).toBeVisible();
  await expect(page.getByTestId("pin-code")).toBeVisible();

  await sentence.first().click({ clickCount: 3 });
  await page.getByTestId("selection-drag").dragTo(page.getByTestId("canvas-drop"), { targetPosition: { x: 460, y: 220 } });
  await expect(page.getByTestId("card").filter({ hasText: "session token should be checked" })).toBeVisible();

  await page.getByTestId("pin-code").click();
  await expect(page.getByTestId("card").filter({ hasText: "verifySession" })).toBeVisible();

  await page.getByTestId("permission-allow").click();
  await expect(page.getByTestId("card").filter({ hasText: "Auth flow notes" })).toBeVisible();
  await expect(page.getByTestId("card").filter({ hasText: "Login sequence" })).toBeVisible();
  await expect(page.getByTestId("card").filter({ hasText: "example.com/login-patterns" })).toBeVisible();

  const frames = page.locator("iframe");
  const count = await frames.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    await expect(frames.nth(i)).toHaveAttribute("sandbox", "allow-scripts");
  }

  await page.getByTestId("fit-view").click();
  await page.getByTestId("card").filter({ hasText: "Auth flow notes" }).click();
  await page.getByTestId("card").filter({ hasText: "Login sequence" }).click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("context-chip")).toHaveCount(2);

  fs.mkdirSync(path.join("docs", "screenshots"), { recursive: true });
  const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  if (!dark) await page.getByTestId("theme-toggle").click();
  await page.screenshot({ path: "docs/screenshots/canvas-dark.png" });
  await page.getByTestId("theme-toggle").click();
  await page.screenshot({ path: "docs/screenshots/canvas-light.png" });

  await expect(page.getByTestId("context-chip")).toHaveCount(2);
  await page.getByTestId("composer").fill("Use those notes.");
  await expect(page.getByTestId("send")).toBeEnabled();
  await page.getByTestId("send").click();
  await expect(page.getByTestId("sent-attachment").filter({ hasText: "Auth flow notes" })).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("card").filter({ hasText: "Auth flow notes" })).toBeVisible();
  await expect(page.getByText("The session token should be checked before the profile lookup.").first()).toBeVisible();
  await expect(page.getByTestId("sent-attachment").filter({ hasText: "Auth flow notes" })).toBeVisible();
});

test("mobile tabs keep chat and canvas in sync", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTestId("new-chat").click();
  await page.getByTestId("composer").fill("Look at src/auth.ts and https://example.com/login-patterns");
  await page.getByTestId("send").click();
  await expect(
    page.getByTestId("assistant-markdown").getByText("The session token should be checked before the profile lookup."),
  ).toBeVisible();
  await page.getByTestId("permission-allow").click();
  await page.getByRole("tab", { name: "Canvas" }).click();
  await expect(page.getByTestId("card").filter({ hasText: "Auth flow notes" }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByTestId("composer")).toBeVisible();
});
