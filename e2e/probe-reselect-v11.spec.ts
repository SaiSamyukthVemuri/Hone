import path from "node:path";
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  seedE2eChartedProbeLot,
  seedE2eProbeInventoryItem,
  getSessionBlockInventoryLinks,
  chartingRolloutEnabledFor,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// HON-305: "Reselect this probe | Change | Clear" in Charting V11. Synthetic fixtures only.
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
  await page.screenshot({ path: path.join(dir, `${info.project.name}-hon305-${name}.png`), fullPage: false });
}

async function setNewView(page: Page) {
  const toggle = page.getByTestId("charting-view-toggle");
  await expect(toggle).toBeVisible({ timeout: T });
  if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
  await expect(page.getByTestId("charting-view-root")).toHaveAttribute("data-charting-view", "new", { timeout: T });
}

async function expectNoHorizontalOverflow(page: Page) {
  const [scrollW, clientW] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scrollW).toBeLessThanOrEqual(clientW);
}

for (const vp of VIEWPORTS) {
  test.describe(`HON-305 reselect at ${vp.name}`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.touch, isMobile: vp.touch });

    test("reselect adds a new probe entry from the same eligible lot, and explains an ineligible one", async ({ page }, info) => {
      const seed = await seedE2eStudio();
      expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(true);
      const { itemId: current } = await seedE2eProbeInventoryItem(seed, { lotNumber: "SYN-CUR", probeKey: F4, expiryDate: "2099-01-01" });
      const { itemId: alternative } = await seedE2eProbeInventoryItem(seed, { lotNumber: "SYN-ALT", probeKey: F4, expiryDate: "2099-06-01" });
      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
      const { blockId } = await seedE2eChartedProbeLot(seed, sessionId, { lotNumber: "SYN-CUR", probeKey: F4, probeLabel: "Synthetic F4", confirmed: true });
      const [{ owner_user_id }] = await sql<{ owner_user_id: string }>(
        `select user_id as owner_user_id from public.practitioners where studio_id = $1 and role = 'owner' and active`,
        [seed.studioId],
      );
      await sql(`update public.session_blocks set probe_inventory_item_id = $1, machine_frequency = '27.12 MHz' where id = $2`, [current, blockId], owner_user_id);

      await loginAsOwner(page, seed);
      const url = `/clients/${clientId}/sessions/${sessionId}`;
      await page.goto(url);
      await setNewView(page);
      const settledUrl = page.url();

      await test.step("a selected probe shows Reselect this probe | Change | Clear", async () => {
        await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
        const reselect = page.getByTestId("probe-reselect");
        await expect(reselect).toHaveText("Reselect this probe", { timeout: T });
        await expect(page.getByTestId("probe-change")).toBeVisible();
        await expect(page.getByTestId("probe-clear")).toBeVisible();
        if (vp.touch) expect((await reselect.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await expectNoHorizontalOverflow(page);
        await reselect.scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-actions`);
      });

      await test.step("reselect opens a new entry with the same probe and lot: no dialog, no navigation", async () => {
        await page.getByTestId("probe-reselect").click();
        await expect(page.getByTestId("probe-reselect-notice")).toHaveText("New probe from the same lot, SYN-CUR.", { timeout: T });
        await expect(page.getByTestId("probe-lot-input")).toHaveValue("SYN-CUR");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(page.url()).toBe(settledUrl);
        await page.getByTestId("probe-reselect-notice").scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-same-lot`);
        await page.getByTestId("save-treatment-area").click();
        await expect.poll(() => getSessionBlockInventoryLinks(sessionId), { timeout: T }).toEqual([
          { lot: "SYN-CUR", itemId: current },
          { lot: "SYN-CUR", itemId: current },
        ]);
        const saved = await sql<{ mode: string | null; primary_area: string | null; probe_key: string | null }>(
          `select mode, primary_area, probe_key from public.session_blocks where session_id = $1 and deleted_at is null order by sort_order, created_at`,
          [sessionId],
        );
        expect(saved.map((r) => [r.mode, r.primary_area, r.probe_key])).toEqual([
          ["thermo", "Chin", F4],
          ["thermo", "Chin", F4],
        ]);
      });

      await test.step("an ineligible lot is not selected: the reason and another lot are offered inline", async () => {
        await sql(`update public.record_keeping_sterile_items set date_discarded = '2026-12-01' where id = $1`, [current], owner_user_id);
        await page.goto(url);
        await setNewView(page);
        await page.getByTestId(/^edit-area-/).last().click({ timeout: T });
        await page.getByTestId("probe-reselect").click();
        const notice = page.getByTestId("probe-reselect-notice");
        await expect(notice).toContainText("Lot SYN-CUR was marked discarded on 2026-12-01, so it was not selected.", { timeout: T });
        await expect(page.getByTestId("probe-lot-input")).toHaveValue("");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expectNoHorizontalOverflow(page);
        await notice.scrollIntoViewIfNeeded();
        await shot(page, info, `${vp.name}-ineligible`);
        await page.getByTestId(`probe-reselect-lot-${alternative}`).click();
        await expect(page.getByTestId("probe-lot-input")).toHaveValue("SYN-ALT");
        await page.getByTestId("save-treatment-area").click();
        await expect.poll(() => getSessionBlockInventoryLinks(sessionId), { timeout: T }).toEqual([
          { lot: "SYN-CUR", itemId: current },
          { lot: "SYN-CUR", itemId: current },
          { lot: "SYN-ALT", itemId: alternative },
        ]);
      });
    });
  });
}
