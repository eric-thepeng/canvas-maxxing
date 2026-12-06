import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("aicanvas-theme", "dark"));
});

async function ensureDark(page: Page) {
  const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  if (!dark) await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveClass(/dark/);
}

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

test("resize the chat column without losing the canvas viewport", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();
  await ensureDark(page);

  const chat = page.locator(".chat");
  const flow = page.locator(".react-flow");
  const splitter = page.getByTestId("splitter");
  const before = await chat.boundingBox();
  const flowBefore = await flow.boundingBox();
  expect(before).toBeTruthy();
  expect(flowBefore).toBeTruthy();

  const notes = page.locator("[data-testid='card'][data-origin='manual-note']");
  const noteCount = await notes.count();
  await page.getByTestId("add-text").click();
  await expect(notes).toHaveCount(noteCount + 1);
  const noteCard = notes.last();
  await page.getByTestId("fit-view").click();
  await page.waitForTimeout(400);
  const viewportBefore = await page.locator(".react-flow__viewport").getAttribute("style");

  const handle = await splitter.boundingBox();
  expect(handle).toBeTruthy();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + 180);
  await page.mouse.down();
  await expect(splitter).toHaveClass(/is-active/);
  await page.mouse.move(handle!.x + 240, handle!.y + 180, { steps: 10 });
  await page.mouse.up();

  const after = await chat.boundingBox();
  const flowAfter = await flow.boundingBox();
  expect(after!.width).toBeGreaterThan(before!.width + 120);
  expect(flowAfter!.width).toBeLessThan(flowBefore!.width - 80);
  expect(await page.locator(".react-flow__viewport").getAttribute("style")).toBe(viewportBefore);
  await expect(noteCard).toBeVisible();

  await page.mouse.move(8, 8);
  const resting = await splitter.evaluate((el) => getComputedStyle(el, "::after").backgroundColor);
  await splitter.hover();
  const hovered = await splitter.evaluate((el) => getComputedStyle(el, "::after").backgroundColor);
  expect(hovered).not.toBe(resting);

  fs.mkdirSync(path.join("docs", "screenshots"), { recursive: true });
  await page.screenshot({ path: "docs/screenshots/chat-resized-dark.png" });

  await page.reload();
  await expect(page.locator("[data-testid='card'][data-origin='manual-note']").last()).toBeVisible();
  const kept = await page.locator(".chat").boundingBox();
  expect(Math.abs(kept!.width - after!.width)).toBeLessThan(8);

  await page.getByTestId("splitter").dblclick();
  const workspace = await page.locator(".workspace").boundingBox();
  const reset = await page.locator(".chat").boundingBox();
  expect(Math.abs(reset!.width - workspace!.width / 3)).toBeLessThan(24);
});

test("card history shows provenance and a previous version", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();
  await ensureDark(page);
  await page.getByTestId("new-chat").click();

  const notes = page.locator("[data-testid='card'][data-origin='manual-note']");
  const noteCount = await notes.count();
  await page.getByTestId("add-text").click();
  await expect(notes).toHaveCount(noteCount + 1);
  const noteCard = notes.last();
  const note = noteCard.locator("textarea");
  await note.fill("alpha draft");
  await note.blur();
  await page.waitForTimeout(1600);
  await note.fill("beta draft");
  await note.blur();
  await noteCard.hover();
  await noteCard.getByTestId("card-history").click();
  const panel = page.getByTestId("history-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("history-created")).toContainText("You");
  await expect(panel.getByTestId("history-created")).toContainText("Manual note");
  await expect(panel.getByTestId("history-change").filter({ hasText: "Edited content" })).toHaveCount(2);
  await panel.getByTestId("history-previous-toggle").last().click();
  await expect(panel.getByTestId("history-previous")).toHaveText("alpha draft");
  await page.screenshot({ path: "docs/screenshots/card-history-previous-dark.png" });
  await panel.getByLabel("Close history").click();

  await page.getByTestId("composer").fill("Look at src/auth.ts and https://example.com/login-patterns");
  await page.getByTestId("send").click();
  await page.getByTestId("permission-allow").click();
  const pinned = page.getByTestId("card").filter({ hasText: "Auth flow notes" }).last();
  await expect(pinned).toBeVisible();
  await expect(pinned).toHaveAttribute("data-origin", "mcp");
  await expect(page.getByTestId("card").filter({ hasText: "example.com/login-patterns" }).first()).toHaveAttribute(
    "data-origin",
    "autocapture",
  );
  await pinned.getByTestId("card-history").click();
  await expect(page.getByTestId("history-panel").getByTestId("history-created")).toContainText("Claude");
  await expect(page.getByTestId("history-panel").getByTestId("history-created")).toContainText("Pinned by Claude");
  await page.getByTestId("history-source").click();
  await expect(page.locator("[data-message-id].flash").first()).toBeAttached();
  await page.screenshot({ path: "docs/screenshots/card-history-dark.png" });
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

test("dropped files show as a chip and expand to an inline preview", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();

  await page.evaluate(() => {
    const drop = document.querySelector("[data-testid='canvas-drop']")!;
    const box = drop.getBoundingClientRect();
    const data = new DataTransfer();
    data.items.add(new File(["# hello preview\n"], "notes.md", { type: "text/markdown" }));
    drop.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.left + 300, clientY: box.top + 300 }),
    );
  });

  const chip = page.locator("[data-testid='card'][data-kind='file']").filter({ hasText: "notes.md" }).last();
  await expect(chip).toHaveAttribute("data-expanded", "false");
  await expect(chip).toContainText("MD text");
  await expect(chip).not.toContainText("hello preview");

  await chip.hover();
  await chip.getByTestId("file-expand").click();
  const card = page.locator("[data-testid='card'][data-kind='file'][data-expanded='true']").filter({ hasText: "notes.md" });
  await expect(card).toContainText("hello preview");

  await card.getByTestId("file-collapse").click();
  await expect(chip).toHaveAttribute("data-expanded", "false");
});

test("add text puts a frameless, auto-growing text box on the canvas", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();

  const boxes = page.locator("[data-testid='card'][data-kind='textbox']");
  const before = await boxes.count();
  await page.getByTestId("add-text").click();
  await expect(boxes).toHaveCount(before + 1);
  const box = boxes.last();
  const area = box.locator("textarea");
  await expect(area).toBeFocused();
  const startHeight = (await box.boundingBox())!.height;
  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Third line");
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(startHeight + 20);
  await area.blur();
  await page.waitForTimeout(600);

  await page.reload();
  await expect(page.locator("[data-kind='textbox'] textarea").last()).toHaveValue(/First line[\s\S]*Third line/);
});

test("cards only show a scrollbar when their content overflows", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByTestId("claude-banner");
  if (await banner.count()) await page.getByTestId("dismiss-banner").click();
  await page.getByTestId("add-text").click();

  const extra = await page.evaluate(() => {
    const overflowing = (el: Element) => {
      const style = getComputedStyle(el);
      const scrolls = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      return scrolls || style.overflowY === "scroll";
    };
    return [...document.querySelectorAll("[data-testid='card']")].map((card) => {
      const scrollers = [card, ...card.querySelectorAll("*")].filter(overflowing);
      return scrollers.length;
    });
  });
  // No card ever has two nested scrollers.
  expect(Math.max(0, ...extra)).toBeLessThanOrEqual(1);
});
