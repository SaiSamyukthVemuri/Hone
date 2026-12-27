import path from "node:path";
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  seedE2eChartedProbeLot,
  seedE2eProbeInventoryItem,
  chartingRolloutEnabledFor,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// HON-307: mark a probe lot used up in Records, undo it, and Reselect refuses it. Synthetic fixtures only.
const T = 20_000;
const F4 = "sterex-gold-two-piece-f4-short";

const VIEWPORTS = [
  { name: "desktop-1440", viewport: { width: 1440, height: 900 }, touch: false },
  { name: "tablet-810", viewport: { width: 810, height: 1080 }, touch: true },
  { name: "phone-390", viewport: { width: 390, height: 844 }, touch: true },
] as const;

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.HONE_E2E_SHOTS_DIR;
  if (!dir) return;
  await page.screenshot({ path: path.join(dir, `${info.project.name}-hon307-${name}.png`), fullPage: false });
}

async function lotState(itemId: string) {
  const [row] = await sql<{ used_up_on: string | null; marked_by_owner: boolean | null }>(
    `select i.used_up_on::text as used_up_on,
            (i.used_up_by_practitioner_id = p.id) as marked_by_owner
       from public.record_keeping_sterile_items i
       left join public.practitioners p on p.studio_id = i.studio_id and p.role = 'owner'
      where i.id = $1`,
    [itemId],
  );
  return row;
}

async function expectNoHorizontalOverflow(page: Page) {
  const [scrollW, clientW] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scrollW).toBeLessThanOrEqual(clientW);
}

async function openLotRow(page: Page, lot: string) {
  const row = page.locator("li", { has: page.locator("span.font-mono", { hasText: lot }) });
  await row.locator("summary").first().click({ timeout: T });
  return row;
}

for (const vp of VIEWPORTS) {
  test.describe(`HON-307 used up at ${vp.name}`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.touch, isMobile: vp.touch });

    test("a lot marked used up leaves current stock and Reselect, and undo restores it", async ({ page }, info) => {
      const seed = await seedE2eStudio();
      expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(true);
      const { itemId: lot } = await seedE2eProbeInventoryItem(seed, { lotNumber: "SYN-UU", probeKey: F4, expiryDate: "2099-01-01" });
      const { itemId: alternative } = await seedE2eProbeInventoryItem(seed, { lotNumber: "SYN-NEXT", probeKey: F4, expiryDate: "2099-06-01" });
      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
      const { blockId } = await seedE2eChartedProbeLot(seed, sessionId, { lotNumber: "SYN-UU", probeKey: F4, probeLabel: "Synthetic F4", confirmed: true });
      const [{ owner_user_id }] = await sql<{ owner_user_id: string }>(
        `select user_id as owner_user_id from public.practitioners where studio_id = $1 and role = 'owner' and active`,
        [seed.studioId],
      );
      await sql(`update public.session_blocks set probe_inventory_item_id = $1, machine_frequency = '27.12 MHz' where id = $2`, [lot, blockId], owner_user_id);
      const [{ today }] = await sql<{ today: string }>(
        `select (now() at time zone timezone)::date::text as today from public.studios where id = $1`,
        [seed.studioId],
      );

      await loginAsOwner(page, seed);

      await test.step("Mark used up in Records: attributed, dated, out of In stock", async () => {
        await page.goto("/records?section=sterile");
        const row = await openLotRow(page, "SYN-UU");
        const toggle = row.getByTestId("sterile-used-up-toggle");
        await expect(toggle).toHaveText("Mark used up", { timeout: T });
        if (vp.touch) expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await toggle.click();
        await expect.poll(() => lotState(lot), { timeout: T }).toEqual({ used_up_on: today, marked_by_owner: true });
        await expect(row.getByText("Used up", { exact: true })).toBeVisible({ timeout: T });
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expectNoHorizontalOverflow(page);
        await toggle.scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-records-used-up`);
        await page.goto("/records?section=sterile&stock=current");
        await expect(page.locator("span.font-mono", { hasText: "SYN-NEXT" })).toBeVisible({ timeout: T });
        await expect(page.locator("span.font-mono", { hasText: "SYN-UU" })).toHaveCount(0);
        const filter = page.getByRole("navigation", { name: "Stock status" }).getByRole("link", { name: "Used up", exact: true });
        if (vp.touch) expect((await filter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await filter.click();
        await expect(filter).toHaveAttribute("aria-current", "page", { timeout: T });
        await expect(page.locator("span.font-mono", { hasText: "SYN-UU" })).toBeVisible();
        await expect(page.locator("span.font-mono", { hasText: "SYN-NEXT" })).toHaveCount(0);
        await expectNoHorizontalOverflow(page);
      });

      await test.step("Reselect refuses the used-up lot with the reason and offers another", async () => {
        const before = await sql<{ id: string; probe_inventory_item_id: string | null; probe_lot_number: string | null }>(
          `select id, probe_inventory_item_id, probe_lot_number from public.session_blocks where session_id = $1 and deleted_at is null`,
          [sessionId],
        );
        await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
        const toggle = page.getByTestId("charting-view-toggle");
        await expect(toggle).toBeVisible({ timeout: T });
        if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
        await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
        await page.getByTestId("probe-reselect").click({ timeout: T });
        const notice = page.getByTestId("probe-reselect-notice");
        await expect(notice).toContainText(`Lot SYN-UU was marked used up on ${today}, so it was not selected.`, { timeout: T });
        await expect(page.getByTestId(`probe-reselect-lot-${alternative}`)).toBeVisible();
        await expect(page.getByTestId("probe-lot-input")).toHaveValue("");
        await expectNoHorizontalOverflow(page);
        await notice.scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-reselect-used-up`);
        const after = await sql<{ id: string; probe_inventory_item_id: string | null; probe_lot_number: string | null }>(
          `select id, probe_inventory_item_id, probe_lot_number from public.session_blocks where session_id = $1 and deleted_at is null`,
          [sessionId],
        );
        expect(after).toEqual(before);
      });

      await test.step("Undo used up puts the lot back in stock", async () => {
        await page.goto("/records?section=sterile");
        const row = await openLotRow(page, "SYN-UU");
        const toggle = row.getByTestId("sterile-used-up-toggle");
        await expect(toggle).toHaveText("Undo used up", { timeout: T });
        await toggle.click();
        await expect.poll(() => lotState(lot), { timeout: T }).toEqual({ used_up_on: null, marked_by_owner: null });
        await page.goto("/records?section=sterile&stock=current");
        await expect(page.locator("span.font-mono", { hasText: "SYN-UU" })).toBeVisible({ timeout: T });
        await page.locator("span.font-mono", { hasText: "SYN-UU" }).scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-records-undone`);
      });
    });
  });
}
