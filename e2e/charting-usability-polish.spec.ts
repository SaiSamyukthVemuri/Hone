import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  getSessionBlockCount,
  getSavedBlockSetup,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const T = 20_000;
async function expectNoHorizontalOverflow(page: Page) {
  const [scrollW, clientW] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(
    scrollW,
    `page must not scroll horizontally (scrollWidth ${scrollW} vs clientWidth ${clientW})`,
  ).toBeLessThanOrEqual(clientW);
}
test("collapse CTA, no-write open/cancel, one-block save, merged observation+reaction chips, multiline notes @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await test.step("A1: zero-block session shows the compact CTA, NOT the full form", async () => {
    await page.goto(url);
    await expect(page.getByTestId("add-settings-block-cta")).toBeVisible({
      timeout: T,
    });
    await expect(
      page.getByText(/Areas treated with these settings/i),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
  await test.step("A2: open then Cancel → returns to the CTA and writes NO block", async () => {
    await page.getByTestId("add-settings-block-cta").click();
    await expect(
      page.getByText(/Areas treated with these settings/i),
    ).toBeVisible({ timeout: T });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByTestId("add-settings-block-cta")).toBeVisible();
    expect(await getSessionBlockCount(sessionId)).toBe(0);
  });
  await test.step("A3/B/C: open, fill the ONE merged chip box (observation + reaction) + multiline notes, save → exactly ONE block", async () => {
    await page.getByTestId("add-settings-block-cta").click();
    await expect(
      page.getByText(/Areas treated with these settings/i),
    ).toBeVisible({ timeout: T });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await expect(
      page.getByText("Treatment observations & skin response"),
    ).toBeVisible();
    await expect(page.getByText("Client / skin response")).toHaveCount(0);
    await page.getByTestId("obs-chip-Dehydrated follicles").click();
    await page.getByTestId("obs-chip-Coarse hair").click();
    await page.getByTestId("obs-chip-Mild redness").click();
    await page
      .getByTestId("additional-notes")
      .fill("line one\nline two\nline three");
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(() => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);
  });
  await test.step("reload + DB: all three picks (incl. the reaction) persist to observation_chips; reaction_type stays NULL; notes round-trip exactly", async () => {
    const saved = await getSavedBlockSetup(sessionId);
    const chips = (saved?.entry as { observation_chips?: string[] } | null)
      ?.observation_chips;
    expect(Array.isArray(chips) ? chips.length : 0).toBe(3);
    expect(chips).toContain("Dehydrated follicles");
    expect(chips).toContain("Coarse hair");
    expect(chips).toContain("Mild redness");
    expect(saved?.reaction_type).toBeNull();
    const comments = (saved?.entry as { comments?: string } | null)?.comments ?? "";
    expect(comments.replace(/\r\n/g, "\n")).toBe("line one\nline two\nline three");
  });
  await test.step("edit the saved block: all three chips reload PRESSED (multi-select); Cancel does not mutate it", async () => {
    await page.goto(url);
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("additional-notes")).toHaveValue(
      /line one\s+line two\s+line three/,
      { timeout: T },
    );
    for (const label of ["Dehydrated follicles", "Coarse hair", "Mild redness"]) {
      await expect(
        page.getByTestId(`obs-chip-${label}`),
      ).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    const after = await getSavedBlockSetup(sessionId);
    expect(after?.reaction_type).toBeNull();
    const afterChips =
      (after?.entry as { observation_chips?: string[] } | null)
        ?.observation_chips ?? [];
    expect(afterChips.length).toBe(3);
    expect(afterChips).toContain("Mild redness");
  });
});

// Every control a finger can reach on the chart, by its own box. Names what is too small, so a new control cannot slip in.
async function tooSmall(page: Page, state: string): Promise<string[]> {
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), `${state}: a finger, not a mouse`).toBe(true);
  return page.getByTestId("charting-view-root").evaluate((root, at) => {
    const small: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('button, summary, select, textarea, a[href], input:not([type="checkbox"], [type="radio"], [type="file"], [type="hidden"])')) {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height >= 43.5) continue;
      small.push(`${at}: ${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}" [${el.dataset.testid ?? ""}] ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    return small;
  }, state);
}

for (const view of ["new", "current"] as const) {
  for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    test(`every control of the ${view} chart is 44 px tall for a finger at ${size.width}px`, async ({ page }) => {
      await page.setViewportSize(size);
      const seed = await seedE2eStudio(undefined, view === "current" ? { chartingView: "current" } : {});
      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
      await loginAsOwner(page, seed);
      await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
      // Constraint: a full-page picture turns the page's finger back into a mouse, so only the last one may be full.
      const shot = (name: string, fullPage = false) => page.screenshot({ path: test.info().outputPath(`${view}-${size.width}-${name}.png`), fullPage });
      const small: string[] = [];

      const cta = page.getByTestId("add-settings-block-cta");
      const chin = page.getByRole("button", { name: "Chin", exact: true });
      await expect(cta.or(chin).first()).toBeVisible({ timeout: T });
      if (await cta.isVisible()) await cta.click();
      await chin.click();
      await page.getByTestId("obs-chip-Coarse hair").click();
      await page.getByRole("button", { name: "Sterex", exact: true }).click();
      small.push(...await tooSmall(page, "form open, probe brand chosen"));
      await expectNoHorizontalOverflow(page);
      await shot("1-form");

      await page.getByTestId("save-treatment-area").click();
      await expect.poll(() => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);
      await expect(page.getByTestId(/^edit-area-/).first()).toBeVisible({ timeout: T });
      small.push(...await tooSmall(page, "area saved"));
      await expectNoHorizontalOverflow(page);
      await shot("2-saved", true);
      expect(small).toEqual([]);
    });
  }
}
