import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eClient,
  seedClientPersonalNotes,
  getClientPersonalNotes,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
async function noOverflow(page: Page, label: string) {
  const w = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(w.s, `${label}: no horizontal overflow (${w.s} vs ${w.c})`).toBeLessThanOrEqual(w.c);
}
test("owner adds bullets to Personal Notes on iPhone; plain text persists", async ({ browser }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await seedClientPersonalNotes(clientId, "Loves gardening.");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  try {
    const page = await ctx.newPage();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=personal`);
    await expect(page.getByTestId("personal-notes-text")).toHaveText("Loves gardening.", { timeout: 20_000 });
    await page.getByRole("button", { name: "Edit personal notes" }).tap();
    const ta = page.locator('textarea[name="personal_notes"]');
    await expect(ta).toBeVisible({ timeout: 20_000 });
    await expect(ta).toHaveValue("Loves gardening.");
    await noOverflow(page, "personal tab @390 (loaded)");
    await ta.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /Add bullet/ }).click();
    await page.keyboard.type("Ask about vacation");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Prefers afternoons");
    await expect(ta).toHaveValue("Loves gardening.\n• Ask about vacation\n• Prefers afternoons");
    await noOverflow(page, "personal tab @390 (bulleting)");
    await page.getByRole("button", { name: /^Save$/ }).click();
    await expect(page.getByText("Saved.")).toBeVisible({ timeout: 15_000 });
    expect((await getClientPersonalNotes(clientId)).replace(/\r\n/g, "\n")).toBe(
      "Loves gardening.\n• Ask about vacation\n• Prefers afternoons",
    );
    await page.reload();
    await expect(page.getByTestId("personal-notes-text")).toHaveText(
      "Loves gardening.\n• Ask about vacation\n• Prefers afternoons",
    );
    await noOverflow(page, "personal tab @390 (after reload)");
  } finally {
    await ctx.close();
  }
});

test("check a lost personal notes reply without replaying the write", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await seedClientPersonalNotes(clientId, "Before");
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?tab=notes`);
  await page.getByRole("button", { name: "Edit personal notes" }).click();
  const notes = page.locator('textarea[name="personal_notes"]');
  const draft = "Synthetic check\n• Second line";
  await notes.fill(draft);
  let dropped = false;
  await page.route("**/clients/**", async route => {
    const request = route.request();
    if (!dropped && request.method() === "POST" && request.headers()["next-action"] &&
        request.postData()?.includes("Synthetic check")) {
      dropped = true;
      await route.fetch({ maxRedirects: 0 });
      return route.abort("failed");
    }
    return route.continue();
  });
  const form = page.locator("form").filter({ has: notes });
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("could not confirm");
  await expect(notes).toHaveValue(draft);
  expect(dropped).toBe(true);
  expect((await getClientPersonalNotes(clientId)).replace(/\r\n/g, "\n")).toBe(draft);
  await form.getByRole("button", { name: "Check save" }).click();
  await expect(page.getByTestId("personal-notes-text")).toHaveText(draft);
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
});
