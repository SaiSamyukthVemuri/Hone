import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;
const WIDTHS = [
  { name: "desktop 1440", viewport: { width: 1440, height: 900 }, touch: false },
  { name: "iPad 810", viewport: { width: 810, height: 1080 }, touch: true },
  { name: "phone 390", viewport: { width: 390, height: 844 }, touch: true },
] as const;

async function expectNoHorizontalOverflow(page: Page) {
  const [scrollW, clientW] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scrollW, `no horizontal scroll (${scrollW} vs ${clientW})`).toBeLessThanOrEqual(clientW);
}

async function expectTouchTarget(page: Page, testId: string) {
  const box = await page.getByTestId(testId).boundingBox();
  expect(box?.height ?? 0, `${testId} is at least 44px tall`).toBeGreaterThanOrEqual(44);
}

const liveActions = (sessionId: string) =>
  sql<{ label_snapshot: string }>(`select label_snapshot from public.session_care_actions where session_id = $1 and removed_at is null order by recorded_at`, [sessionId]);
const allActions = async (sessionId: string) =>
  Number((await sql<{ n: string }>(`select count(*)::text as n from public.session_care_actions where session_id = $1`, [sessionId]))[0].n);

for (const w of WIDTHS) {
  test.describe(`care provided @${w.name}`, () => {
    test.use({ viewport: w.viewport, hasTouch: w.touch, isMobile: w.viewport.width === 390 });

    test("owner adds shortcuts; a chart records only what is selected and saved; removal needs a confirmation", async ({ page }) => {
      const seed = await seedE2eStudio();
      await loginAsOwner(page, seed);

      await test.step("Settings › Care shortcuts: add two shortcuts; adding records nothing on any chart", async () => {
        await page.goto("/settings/care-shortcuts");
        await expect(page.getByRole("heading", { name: "Care shortcuts" })).toBeVisible({ timeout: T });
        for (const label of ["Aloe applied", "Cold compress"]) {
          await page.getByLabel("New shortcut").fill(label);
          await page.getByRole("button", { name: "Add shortcut" }).click();
          await expect(page.getByTestId(`care-shortcut-${label}`)).toBeVisible({ timeout: T });
        }
        await expectNoHorizontalOverflow(page);
        await page.screenshot({ path: test.info().outputPath(`settings-${w.viewport.width}.png`), fullPage: true });
      });

      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
      const url = `/clients/${clientId}/sessions/${sessionId}`;

      await test.step("opening the chart offers the shortcuts unselected and writes nothing", async () => {
        await page.goto(url);
        await expect(page.getByTestId("care-provided")).toBeVisible({ timeout: T });
        await expect(page.getByTestId("care-chip-Aloe applied")).toHaveAttribute("aria-pressed", "false");
        await expect(page.getByTestId("care-chip-Cold compress")).toHaveAttribute("aria-pressed", "false");
        await expect(page.getByTestId("care-save")).toBeDisabled();
        expect(await allActions(sessionId)).toBe(0);
        if (w.touch) await expectTouchTarget(page, "care-chip-Aloe applied");
        await expectNoHorizontalOverflow(page);
      });

      await test.step("selecting shows Not saved yet and still writes nothing", async () => {
        await page.getByTestId("care-chip-Aloe applied").click();
        await expect(page.getByTestId("care-chip-Aloe applied")).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("care-not-saved")).toBeVisible();
        expect(await allActions(sessionId)).toBe(0);
        await page.getByTestId("care-provided").screenshot({ path: test.info().outputPath(`chart-selected-${w.viewport.width}.png`) });
      });

      await test.step("Save records exactly the selection, with the wording as shown", async () => {
        await page.getByTestId("care-save").click();
        await expect.poll(async () => (await liveActions(sessionId)).map((r) => r.label_snapshot), { timeout: T }).toEqual(["Aloe applied"]);
        await page.reload();
        await expect(page.getByTestId("care-recorded-Aloe applied")).toBeVisible({ timeout: T });
        await expect(page.getByTestId("care-chip-Aloe applied")).toHaveCount(0);
        await expect(page.getByTestId("care-chip-Cold compress")).toHaveAttribute("aria-pressed", "false");
        await expectNoHorizontalOverflow(page);
      });

      await test.step("Remove asks first; Keep changes nothing; confirming and saving removes it and keeps the row", async () => {
        if (w.touch) await expectTouchTarget(page, "care-remove-Aloe applied");
        await page.getByTestId("care-remove-Aloe applied").click();
        const dialog = page.getByRole("alertdialog", { name: "Remove from this visit?" });
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "Keep" }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByTestId("care-save")).toBeDisabled();
        await page.getByTestId("care-remove-Aloe applied").click();
        await page.getByRole("alertdialog", { name: "Remove from this visit?" }).getByRole("button", { name: "Remove" }).click();
        await expect(page.getByTestId("care-not-saved")).toBeVisible();
        expect((await liveActions(sessionId)).length).toBe(1);
        await page.getByTestId("care-save").click();
        await expect.poll(async () => (await liveActions(sessionId)).length, { timeout: T }).toBe(0);
        expect(await allActions(sessionId)).toBe(1);
        await page.screenshot({ path: test.info().outputPath(`chart-after-remove-${w.viewport.width}.png`), fullPage: true });
      });
    });
  });
}
