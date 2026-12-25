import path from "node:path";
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedNoStudioAuthUser,
  seedE2eDraftElectrolysisSession,
  seedE2eLegacyBlock,
  seedE2eChartedThermolysisBlock,
  getSessionBlockCount,
  getSavedBlockSetup,
  seedPinnedNote,
  sql,
  chartingRolloutEnabledFor,
  enrollStudioInChartingRollout,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { sessionPaymentRegion } from "../e2e-payment/helpers/checkout-flow";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
const T = 20_000;
const root = (page: Page) => page.getByTestId("charting-view-root");
async function expectNoHorizontalOverflow(page: Page) {
  const [scrollW, clientW] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scrollW, `no horizontal scroll (scrollWidth ${scrollW} vs clientWidth ${clientW})`).toBeLessThanOrEqual(clientW);
}
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.HONE_E2E_SHOTS_DIR;
  if (!dir) return;
  await root(page).screenshot({ path: path.join(dir, `${info.project.name}-${name}.png`) });
}
// A studio that nobody enrolled is outside the rollout, unless the rollout is on for every studio, as on Kappa.
const machineRolloutOnForAll = async () =>
  (await sql<{ mode: string }>("select mode from public.platform_rollouts where key = 'charting_new_view_xcell'"))[0]?.mode === "all";
async function expectTouchFloorAndNoOverflow(page: Page, state: string) {
  const toggleBox = await page.getByTestId("charting-view-toggle").boundingBox();
  expect(toggleBox, `${state}: the switch is on screen`).not.toBeNull();
  expect(toggleBox!.height, `${state}: the switch is at least 44px tall`).toBeGreaterThanOrEqual(44);
  const save = page.getByTestId("save-treatment-area");
  if (await save.count()) {
    const b = await save.first().boundingBox();
    expect(b!.height, `${state}: Save is at least 44px tall`).toBeGreaterThanOrEqual(44);
  }
  await expectNoHorizontalOverflow(page);
}
async function setView(page: Page, view: "current" | "new") {
  const toggle = page.getByTestId("charting-view-toggle");
  if ((await toggle.getAttribute("aria-checked")) === String(view === "new")) return;
  await toggle.click();
  await expect(root(page)).toHaveAttribute("data-charting-view", view, { timeout: T });
}
// An unfinished chart opened in New keeps its empty add form when the view changes to Current.
async function editInCurrent(page: Page, area: number) {
  await expect(page.getByRole("heading", { name: "Add settings block" })).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByTestId("additional-notes")).toHaveCount(0, { timeout: T });
  await page.getByTestId(/^edit-area-/).nth(area).click();
}
async function saveBlock(page: Page, area: string, note: string) {
  await page.getByRole("button", { name: area, exact: true }).click();
  await page.getByTestId("additional-notes").fill(note);
  await page.getByTestId("save-treatment-area").click();
}
async function blockRows(sessionId: string) {
  return sql<{ primary_area: string; comments: string | null }>(
    `select b.primary_area, e.comments from public.session_blocks b
       left join lateral (select comments from public.electrolysis_entries where block_id = b.id and deleted_at is null order by created_at limit 1) e on true
      where b.session_id = $1 and b.deleted_at is null order by b.sort_order, b.created_at`,
    [sessionId],
  );
}
async function storedView(email: string): Promise<string | null> {
  const rows = await sql<{ v: string | null }>(`select raw_user_meta_data->>'charting_view' as v from auth.users where email = $1`, [email]);
  return rows[0]?.v ?? null;
}
async function expectAllergyOnFirstScreen(page: Page, width: number, height: number) {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await sql(`update public.clients set allergies = 'Latex' where id = $1`, [clientId]);
  await seedPinnedNote(seed.studioId, clientId, "Prefers short breaks.");
  await page.setViewportSize({ width, height });
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
  const allergy = page.getByTestId("chart-allergies");
  await expect(allergy).toContainText("Latex", { timeout: T });
  const box = (await allergy.boundingBox())!;
  const bar = (await page.getByTestId("chart-action-bar").boundingBox())!;
  const name = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  const states = (await page.getByTestId("header-state-chart").boundingBox())!;
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(box.y).toBeGreaterThanOrEqual(name.y + name.height);
  expect(box.y + box.height, "the whole warning is above the bar").toBeLessThanOrEqual(Math.min(height, bar.y));
  expect(box.y + box.height, "the warning comes before the visit states").toBeLessThanOrEqual(states.y);
  await expect(page.getByTestId("visit-states")).toBeHidden();
  expect(await page.getByRole("button", { name: "Checkout", exact: true }).count()).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "Finish chart", exact: true })).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
}
for (const [width, height] of [[360, 640], [375, 667], [390, 844], [430, 932]] as const) {
  test(`at ${width}px the allergy is on the first screen, under the name and clear of the bar, and nothing shows twice`, async ({ page }) => {
    await expectAllergyOnFirstScreen(page, width, height);
  });
}
async function expectLatePressesHarmless(page: Page, width: number, height: number) {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await sql(`update public.sessions set aftercare_and_risks_explained_at = now() where id = $1`, [sessionId]);
  await page.setViewportSize({ width, height });
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  const another = (await page.getByTestId("save-and-add-another").boundingBox())!;
  await page.getByTestId("save-and-add-another").click();
  await expect(page.getByText("Block saved. Ready for the next area.")).toBeVisible({ timeout: T });
  await page.mouse.click(another.x + another.width / 2, another.y + another.height / 2);
  await expect(page.getByTestId("empty-block-message")).toBeVisible();
  expect(await getSessionBlockCount(sessionId), "the second press stored nothing").toBe(1);
  await page.getByRole("button", { name: "Upper lip", exact: true }).click();
  const save = (await page.getByTestId("save-treatment-area").boundingBox())!;
  await page.getByTestId("save-treatment-area").click();
  await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
  await page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(sessionId));
  const [row] = await sql<{ done: string | null }>(`select chart_completed_at as done from public.sessions where id = $1`, [sessionId]);
  expect(row.done, "the second press did not finish the chart").toBeNull();
  expect(await getSessionBlockCount(sessionId)).toBe(2);
}
for (const [width, height] of [[390, 844], [820, 1180], [1440, 900]] as const) {
  test(`at ${width}px a late second press on a save button stores nothing more and does not finish the chart`, async ({ page }) => {
    await expectLatePressesHarmless(page, width, height);
  });
}
async function expectOneFormAtATime(page: Page, width: number, height: number) {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await page.setViewportSize({ width, height });
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
  const form = page.locator("[data-focus-editor]");
  const minutes = form.getByLabel(/^Minutes performed/);
  await form.getByRole("button", { name: "Chin", exact: true }).click();
  await minutes.fill("9999");
  await page.getByRole("button", { name: "Finish chart", exact: true }).click();
  await expect(page.getByTestId("confirm-dialog")).toContainText("Save your open block?");
  await page.getByTestId("confirm-dialog-confirm").click();
  const bar = page.getByTestId("chart-action-bar");
  await expect(bar.getByRole("alert")).toBeVisible({ timeout: T });
  for (const button of [bar.getByRole("button", { name: "Finish chart", exact: true }), page.getByTestId("save-treatment-area"), page.getByTestId("cancel-treatment-area")]) await button.click({ trial: true });
  await minutes.fill("12");
  await page.getByTestId("save-and-add-another").click();
  await expect(page.getByText("Block saved. Ready for the next area.")).toBeVisible({ timeout: T });
  await form.getByRole("button", { name: "Jawline", exact: true }).click();
  await minutes.fill("17");
  await expect(page.getByTestId("new-view-hint-save-row")).toContainText("Jawline");
  await page.locator('[data-testid^="edit-area-"]').click();
  await expect(form).toHaveCount(1);
  await expect(page.getByText("Save or cancel this area before you open another.")).toBeInViewport();
  await expect(minutes).toHaveValue("17");
  await page.getByTestId("cancel-treatment-area").click();
  await page.getByTestId("confirm-dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.locator('[data-testid^="edit-area-"]').click();
  await minutes.fill("14");
  await expect(page.getByTestId("new-view-hint-save-row")).toContainText("Chin");
  await page.getByTestId("save-treatment-area").click();
  await expect(form).toHaveCount(0, { timeout: T });
  const rows = await sql<{ minutes_performed: number }>(`select minutes_performed from public.session_blocks where session_id = $1 and deleted_at is null`, [sessionId]);
  expect(rows.map((row) => row.minutes_performed), "one block, with the correction").toEqual([14]);
}
for (const [width, height] of [[390, 844], [820, 1180], [1440, 900]] as const) {
  test(`at ${width}px one form is open at a time, its save row names the area, and a refused Finish covers no button`, async ({ page }) => {
    await expectOneFormAtATime(page, width, height);
  });
}
test.describe("on a touch screen, where every control is at least 44px tall", () => {
test.use({ hasTouch: true, isMobile: true });
test("an owner outside the machine rollout can switch, keep drafts and remember Focus", async ({ page }, testInfo) => {
  const seed = await seedE2eStudio();
  expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(await machineRolloutOnForAll());
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  const toggle = page.getByTestId("charting-view-toggle");
  const nextVisitDraft = page.getByPlaceholder(/Upper lip: start lower/);
  await test.step("V11 is the default without writing a preference, with the machine rollout off or on", async () => {
    expect(await storedView(seed.ownerEmail)).toBeNull();
    await page.goto(url);
    await expect(toggle).toBeVisible({ timeout: T });
    await expect(toggle).toHaveAttribute("role", "switch");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(root(page)).toHaveAttribute("data-charting-view", "new");
    await expectTouchFloorAndNoOverflow(page, "new, default");
    expect(await storedView(seed.ownerEmail)).toBeNull();
  });
  await test.step("an explicit Classic choice survives reload, with an accessible switch and no New view steps", async () => {
    await setView(page, "current");
    await expect.poll(() => storedView(seed.ownerEmail), { timeout: T }).toBe("current");
    await page.reload();
    await expect(toggle).toBeVisible({ timeout: T });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(root(page)).toHaveAttribute("data-charting-view", "current");
    for (const n of [1, 2, 3, 4, 5]) await expect(page.getByTestId(`new-view-step-${n}`)).toHaveCount(0);
    await expect(page.getByTestId("charting-view-summary")).toHaveCount(0);
    await expect(page.getByTestId("session-photo-upload")).toBeHidden();
    await expectNoHorizontalOverflow(page);
    await expectTouchFloorAndNoOverflow(page, "current, saved");
    await shot(page, testInfo, "1-current-saved");
  });
  await test.step("open the block form and type unsaved values", async () => {
    await page.getByTestId("add-settings-block-cta").click();
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByTestId("obs-chip-Coarse hair").click();
    await page.getByTestId("additional-notes").fill("unsaved note, not yet saved");
    await nextVisitDraft.fill("synthetic unsaved next-visit note");
    await expectTouchFloorAndNoOverflow(page, "current, block form open");
  });
  await test.step("switch to New: no charting request, no navigation, the same DOM node, the unsaved values kept, no row written", async () => {
    await page.getByTestId("charting-view-content").evaluate((el) => el.setAttribute("data-e2e-same-node", "1"));
    const posts: { action: string | undefined; body: string | null }[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push({ action: r.headers()["next-action"], body: r.postData() });
    });
    const before = page.url();
    await toggle.click();
    await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
    await expect.poll(() => posts.length, { timeout: T }).toBe(1);
    expect(posts[0].action, "the POST is a server action").toBeTruthy();
    expect(JSON.parse(posts[0].body ?? "null")).toEqual(["new"]);
    await page.waitForTimeout(500);
    expect(posts.length, "nothing else was posted after the switch").toBe(1);
    expect(page.url()).toBe(before);
    await expect(page.getByTestId("charting-view-content")).toHaveAttribute("data-e2e-same-node", "1");
    await expect(page.getByTestId("additional-notes")).toHaveValue("unsaved note, not yet saved");
    await expect(page.getByTestId("obs-chip-Coarse hair")).toHaveAttribute("aria-pressed", "true");
    await expect(nextVisitDraft).toHaveValue("synthetic unsaved next-visit note");
    for (const view of ["current", "new"] as const) {
      await setView(page, view);
      await expect(page.getByTestId("charting-view-content")).toHaveAttribute("data-e2e-same-node", "1");
      await expect(page.getByTestId("additional-notes")).toHaveValue("unsaved note, not yet saved");
      await expect(page.getByTestId("obs-chip-Coarse hair")).toHaveAttribute("aria-pressed", "true");
      await expect(nextVisitDraft).toHaveValue("synthetic unsaved next-visit note");
    }
    await expect.poll(() => posts.length, { timeout: T }).toBe(3);
    expect(posts.map(({ body }) => JSON.parse(body ?? "null"))).toEqual([["new"], ["current"], ["new"]]);
    expect(await getSessionBlockCount(sessionId)).toBe(0);
    expect((await sql<{ next_session_note: string | null }>(`select next_session_note from public.sessions where id = $1`, [sessionId]))[0]?.next_session_note).toBeNull();
    await expectTouchFloorAndNoOverflow(page, "new, block form open");
    await shot(page, testInfo, "2-new-after-switch-unsaved-kept");
  });
  await test.step("New view shows one column, no This visit rail, and offers payment details on demand", async () => {
    for (const n of [1, 2, 3, 4]) await expect(page.getByTestId(`new-view-step-${n}`)).toBeVisible();
    await expect(page.getByTestId("charting-view-summary")).toHaveCount(0);
    for (const id of ["copy-last-visit", "reuse-settings"]) {
      await expect(page.getByTestId(id), "always in the editor's header").toBeVisible();
      await expect(page.getByTestId(id), "nothing to copy on a first visit").toBeDisabled();
    }
    const upload = page.getByTestId("session-photo-upload");
    await expect(upload).toBeVisible();
    await expect(upload.locator("label")).toBeVisible();
    const photoInput = upload.locator('input[type="file"]');
    await expect(photoInput).toHaveAccessibleName("Upload photos");
    await expect(photoInput).toBeEnabled();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const paymentDetails = page.locator("#session-payment details").first();
    const paymentSummary = paymentDetails.locator("summary").first();
    await expect(paymentSummary).toHaveText("Payment details");
    const paymentStep = page.getByTestId("new-view-step-5");
    await expect(paymentStep).toBeAttached();
    await expect(paymentStep).toBeHidden();
    await paymentSummary.click();
    await expect(paymentStep).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const boxes = await Promise.all([1, 2, 3, 4, 5].map(async (n) => (await page.getByTestId(`new-view-step-${n}`).boundingBox())!));
    const sideBySide = page.viewportSize()!.width >= 1024;
    for (const steps of sideBySide ? [boxes.slice(0, 3), boxes.slice(3)] : [boxes]) {
      const ys = steps.map((box) => box.y);
      expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    }
    if (sideBySide) expect(boxes[3]!.x, "the visit papers stand beside the open block").toBeGreaterThan(boxes[0]!.x);
    const save = (await page.getByTestId("save-treatment-area").boundingBox())!;
    expect(save.y + save.height, "Save block is on screen without scrolling").toBeLessThanOrEqual(page.viewportSize()!.height);
    await paymentSummary.click();
    await expect(paymentStep).toBeHidden();
    await shot(page, testInfo, "3-new-steps-focus");
  });
  await test.step("the choice is remembered: stored for the user, and still New after a reload", async () => {
    await expect.poll(() => storedView(seed.ownerEmail), { timeout: T }).toBe("new");
  });
  await test.step("save from New: exactly one block, with the values typed before the switch", async () => {
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(() => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);
    const saved = await getSavedBlockSetup(sessionId);
    const entry = saved?.entry as { comments?: string; observation_chips?: string[] } | null;
    expect(entry?.comments).toBe("unsaved note, not yet saved");
    expect(entry?.observation_chips).toContain("Coarse hair");
  });
  await test.step("reload opens in New, and the same record opens in Current with the same values", async () => {
    await page.goto(url);
    await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
    await toggle.click();
    await expect(root(page)).toHaveAttribute("data-charting-view", "current", { timeout: T });
    for (const n of [1, 2, 3, 4, 5]) await expect(page.getByTestId(`new-view-step-${n}`)).toHaveCount(0);
    await editInCurrent(page, 0);
    await expect(page.getByTestId("additional-notes")).toHaveValue("unsaved note, not yet saved", { timeout: T });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await getSessionBlockCount(sessionId)).toBe(1);
    await expect.poll(() => storedView(seed.ownerEmail), { timeout: T }).toBe("current");
    await expectNoHorizontalOverflow(page);
  });
});
test("multi-block and edit and re-save: two areas saved in New read in Current; an edit in either view reads in the other after a reload", async ({ page }) => {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await page.goto(url);
  await expect(page.getByTestId("charting-view-toggle")).toBeVisible({ timeout: T });
  await test.step("save two blocks with different areas and notes from New", async () => {
    await setView(page, "new");
    await expect(page.getByRole("heading", { name: "New treatment block" })).toBeVisible();
    await expect(page.getByText("Add an area", { exact: true })).toBeHidden();
    await saveBlock(page, "Chin", "chin note A");
    await expect.poll(() => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);
    await expect(page.getByRole("heading", { name: "New treatment block" })).toHaveCount(0, { timeout: T });
    await expect(page.getByRole("button", { name: /settings block/ })).toHaveCount(1);
    await page.getByTestId("add-settings-block-cta").click();
    await saveBlock(page, "Upper lip", "lip note B");
    await expect.poll(() => getSessionBlockCount(sessionId), { timeout: T }).toBe(2);
    // The block count is persisted before the pending edit form unmounts.
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    await expectTouchFloorAndNoOverflow(page, "new, two blocks saved");
  });
  await test.step("Current shows both, with the same areas and notes", async () => {
    await page.goto(url);
    await setView(page, "current");
    await expect(page.getByTestId(/^edit-area-/)).toHaveCount(2, { timeout: T });
    const rows = await blockRows(sessionId);
    expect(rows.map((r) => [r.primary_area, r.comments])).toEqual([["Chin", "chin note A"], ["Upper lip", "lip note B"]]);
    await expectTouchFloorAndNoOverflow(page, "current, two blocks");
  });
  await test.step("edit the first block in Current, save, reload: New shows the edit", async () => {
    await editInCurrent(page, 0);
    await page.getByTestId("additional-notes").fill("chin note A, edited in Current");
    await expectTouchFloorAndNoOverflow(page, "current, edit form open");
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(async () => (await blockRows(sessionId))[0].comments, { timeout: T }).toBe("chin note A, edited in Current");
    await page.goto(url);
    await setView(page, "new");
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("additional-notes")).toHaveValue("chin note A, edited in Current", { timeout: T });
    await expectTouchFloorAndNoOverflow(page, "new, edit form open");
  });
  await test.step("edit the second block in New, save, reload: Current shows the edit; still exactly two blocks", async () => {
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByTestId(/^edit-area-/).nth(1).click();
    await page.getByTestId("additional-notes").fill("lip note B, edited in New");
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(async () => (await blockRows(sessionId))[1].comments, { timeout: T }).toBe("lip note B, edited in New");
    await page.goto(url);
    await setView(page, "current");
    await editInCurrent(page, 1);
    await expect(page.getByTestId("additional-notes")).toHaveValue("lip note B, edited in New", { timeout: T });
    expect(await getSessionBlockCount(sessionId)).toBe(2);
  });
});
});
test("Focus reuses native settings for another area and the exact machine and readings survive reopening", async ({ page }, testInfo) => {
  test.skip(!["chromium", "desktop-chromium"].includes(testInfo.project.name), "database persistence is covered once on the desktop project");
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const profile = "dectro-apilus:junior-3g";
  const version = 3;
  const mode = "flash";
  const contracts = planContractPublication().publish.filter((row) =>
    row.p_machine_profile_id === profile && row.p_machine_profile_version === version
    && ["thermolysis", mode].includes(row.p_mode_key));
  expect(contracts.map((row) => row.p_mode_key).sort()).toEqual([mode, "thermolysis"]);
  for (const publication of contracts) {
    await publishMachineContractFixture(publication);
  }
  const machineName = "Focus treatment room Junior";
  const machines = await sql<{ id: string; display_name: string }>(
    `insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1,$2,$3,$4), ($1,$2,$3,'Spare Junior') returning id, display_name`,
    [seed.studioId, profile, version, machineName],
  );
  const deviceId = machines.find((machine) => machine.display_name === machineName)!.id;
  const readAreas = () => sql<{ id: string; primary_area: string; studio_machine_id: string; machine_profile_id: string; machine_mode_key: string; minutes_performed: number | null; comments: string | null }>(
    `select b.id, b.primary_area, b.studio_machine_id, b.machine_profile_id, b.machine_mode_key, b.minutes_performed, e.comments
     from public.session_blocks b left join lateral (
       select comments from public.electrolysis_entries where block_id=b.id and deleted_at is null order by created_at limit 1
     ) e on true where b.session_id=$1 and b.deleted_at is null order by b.sort_order, b.created_at`, [sessionId],
  );
  const readSettings = (blockId: string) => sql<{ studio_machine_id: string; machine_profile_id: string; machine_profile_version: number; mode_key: string; field_key: string; value: string }>(
    `select studio_machine_id, machine_profile_id, machine_profile_version, mode_key, field_key,
            coalesce(value_text, trim_scale(value_numeric)::text) as value
     from public.treatment_setup_readings where session_block_id=$1 order by field_key`, [blockId],
  );

  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await page.goto(url);
  await setView(page, "new");
  const sourceArea = page.getByRole("button", { name: "Chin", exact: true });
  await sourceArea.click();
  const select = page.getByTestId("machine-select");
  const open = page.getByTestId("machine-first-open");
  await expect(select.or(open)).toBeVisible({ timeout: T });
  if (await open.isVisible()) await open.click();
  await select.selectOption(deviceId);
  await expect(page.getByTestId("machine-mode-thermolysis")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId(`machine-mode-${mode}`).click();
  await expect(page.getByTestId(`machine-mode-${mode}`)).toHaveAttribute("aria-pressed", "true");
  const values = { hf_pulse_time: "0.3", hf_intensity: "42", pulse_count: "1", program_identifier: "007" };
  for (const [field, value] of Object.entries(values)) await page.getByTestId(`reading-${field}`).fill(value);
  await page.getByTestId("additional-notes").fill("Synthetic note on the source treatment");
  await page.getByTestId("save-treatment-area").click();
  await expect.poll(async () => (await readAreas()).length, { timeout: T }).toBe(1);
  const [original] = await readAreas();
  const sourceSettings = await readSettings(original.id);
  expect(sourceSettings).toHaveLength(4);
  expect(original).toMatchObject({ primary_area: "Chin", studio_machine_id: deviceId, machine_profile_id: profile, machine_mode_key: mode });
  await expect(page.getByRole("heading", { name: "New treatment block" })).toHaveCount(0, { timeout: T });

  await page.getByTestId(`reuse-area-${original.id}`).click();
  await expect(select).toHaveValue(deviceId, { timeout: T });
  await expect(select).toBeEnabled();
  await expect(page.getByTestId(`machine-mode-${mode}`)).toHaveAttribute("aria-pressed", "true");
  for (const [field, value] of Object.entries(values)) await expect(page.getByTestId(`reading-${field}`)).toHaveValue(value);
  await expect(page.getByTestId("additional-notes")).toHaveValue("");
  await page.getByRole("button", { name: "Upper lip", exact: true }).click();
  await page.getByTestId("reading-hf_intensity").fill("45");
  await page.getByTestId("save-treatment-area").click();
  await expect.poll(async () => (await readAreas()).length, { timeout: T }).toBe(2);
  const [, reused] = await readAreas();
  expect(reused).toMatchObject({ primary_area: "Upper lip", studio_machine_id: deviceId, machine_profile_id: profile, machine_mode_key: mode, minutes_performed: null, comments: null });
  expect(await readSettings(reused.id)).toEqual(sourceSettings.map((reading) => reading.field_key === "hf_intensity" ? { ...reading, value: "45" } : reading));
  expect(await readSettings(original.id)).toEqual(sourceSettings);

  await page.goto(url);
  await page.getByTestId(`edit-area-${reused.id}`).click();
  await expect(page.getByTestId("machine-select")).toHaveValue(deviceId, { timeout: T });
  await expect(page.getByTestId(`machine-mode-${mode}`)).toHaveAttribute("aria-pressed", "true");
  const record = page.getByTestId("machine-first-panel").getByTestId("machine-recorded-setups");
  await expect(record).toContainText(machineName);
  await expect(record).toContainText("45");
  await expect(record).toContainText("007");
});

test.describe("history, notes and other people on a touch screen, where every control is at least 44px tall", () => {
test.use({ hasTouch: true, isMobile: true });
test("history: sessions saved before the machine-first model, and an older machine block, open and read the same in both views", async ({ page }) => {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const { blockId: legacyId } = await seedE2eLegacyBlock(seed, sessionId, { primaryArea: "Chin", sortOrder: 0 });
  const { blockId: thermoId } = await seedE2eChartedThermolysisBlock(seed, sessionId, {
    primaryArea: "Upper lip", energyLevel: 3, machineFrequency: "13.56 MHz", thermolysisIntensityPercent: 40, thermolysisDurationSeconds: 2, pulseCount: 1, minutesPerformed: 7,
  });
  const readStoredHistory = () => sql(
    `select b.id, b.primary_area, b.mode, b.machine_frequency, trim_scale(b.energy_level)::text as energy_level,
            b.minutes_performed, e.id as entry_id, trim_scale(e.thermolysis_intensity_percent)::text as intensity,
            trim_scale(e.thermolysis_duration_seconds)::text as duration, e.pulse_count
     from public.session_blocks b
     left join public.electrolysis_entries e on e.block_id = b.id and e.deleted_at is null
     where b.session_id = $1 and b.deleted_at is null
     order by b.sort_order`, [sessionId],
  );
  const storedHistory = await readStoredHistory();
  expect(storedHistory).toMatchObject([
    { id: legacyId, primary_area: "Chin", mode: null, machine_frequency: null },
    {
      id: thermoId, primary_area: "Upper lip", mode: "thermo", machine_frequency: "13.56 MHz",
      energy_level: "3", minutes_performed: 7, intensity: "40", duration: "2", pulse_count: 1,
    },
  ]);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await page.goto(url);
  await expect(page.getByTestId("charting-view-toggle")).toBeVisible({ timeout: T });
  const legacyArea = page.getByTestId(`area-section-${legacyId}`);
  const thermoArea = page.getByTestId(`area-section-${thermoId}`);
  for (const view of ["current", "new"] as const) {
    await setView(page, view);
    await expect(page.getByTestId(/^edit-area-/)).toHaveCount(2);
    await expect(legacyArea.getByRole("heading", { name: "Chin", exact: true })).toBeVisible();
    await expect(thermoArea.getByRole("heading", { name: "Upper lip", exact: true })).toBeVisible();
    if (view === "current") {
      await expect(thermoArea).toContainText(/Thermolysis.*EL 3.*7 min/);
      await expect(thermoArea).toContainText(/Thermolysis:\s*2 seconds\s*·\s*40%\s*·\s*1 pulse/);
      await expect(thermoArea).toContainText("13.56 MHz");
    } else {
      await expect(thermoArea).toContainText("7 min");
      await expect(thermoArea).toContainText(/Thermolysis\s*·\s*EL 3/);
      await expect(thermoArea).toContainText(/2 s\s*·\s*40%\s*·\s*1 pulse/);
      await expect(thermoArea).not.toContainText("13.56 MHz");
    }
    await expect(page.locator("main")).not.toContainText("Application error");
    expect(await readStoredHistory()).toEqual(storedHistory);
  }
  expect(await getSessionBlockCount(sessionId)).toBe(2);
  await expectTouchFloorAndNoOverflow(page, "new, historical blocks");
});
test("next-visit note: saved in one view, shown and recalled in the other", async ({ page }) => {
  const seed = await seedE2eStudio();
  await enrollStudioInChartingRollout(seed.studioId);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const previousNote = "Synthetic previous visit note";
  const caution = "Synthetic caution on the left chin";
  const pinnedNote = "Synthetic pinned note for this client";
  const allergy = "Synthetic allergy on file";
  const [previousVisit] = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, client_id, practitioner_id, modality, started_at, next_session_note)
     select studio_id, client_id, practitioner_id, modality, started_at - interval '7 days', $2
     from public.sessions where id = $1 returning id`,
    [sessionId, previousNote],
  );
  await sql(
    `insert into public.session_blocks
       (studio_id, session_id, sort_order, primary_area, side, mode, minutes_performed, caution_for_next_session, caution_note)
     values ($1,$2,1,'Chin','left','blend',12,true,$3), ($1,$2,2,'Neck','center','blend',5,true,null)`,
    [seed.studioId, previousVisit.id, caution],
  );
  await seedPinnedNote(seed.studioId, clientId, pinnedNote);
  await sql(`update public.clients set allergies = $1 where id = $2`, [allergy, clientId]);
  await loginAsOwner(page, seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await page.goto(url);
  await expect(page.getByTestId("charting-view-toggle"), "the switch must exist: the studio must be enrolled in the platform rollout").toBeVisible({ timeout: T });
  const previousNoteText = page.getByText(previousNote, { exact: true });
  const previousVisitLink = page.getByTestId("from-last-visit-link");
  const openLastVisit = page.getByTestId("last-visit-open");
  const lastVisit = page.getByTestId("confirm-dialog");
  const cautions = page.getByTestId("previous-treatment-cautions");
  for (const view of ["current", "new"] as const) {
    await setView(page, view);
    await expect(previousNoteText).toBeVisible();
    await expect(previousNoteText).toHaveCount(1);
    if (view === "new") await openLastVisit.click();
    await expect(previousVisitLink).toHaveAttribute("href", `/clients/${clientId}/sessions/${previousVisit.id}`);
    if (view === "new") await lastVisit.getByRole("button", { name: "Close", exact: true }).click();
    await expect(cautions).toHaveCount(1);
    await expect(cautions).toBeVisible();
    await expect(cautions).toContainText(caution);
    await expect(cautions).toContainText("flagged to watch.");
    await expect(cautions).not.toContainText(previousNote);
    await expect(cautions).not.toContainText(pinnedNote);
    await expect(page.getByTestId("chart-allergies")).toContainText(allergy);
    await expect(page.getByTestId("chart-allergies")).toBeInViewport();
  }
  const settingsCard = page.getByTestId("last-treatment-memory");
  await expect(settingsCard).toBeHidden();
  await expect(page.getByText(pinnedNote, { exact: true })).toBeVisible();
  await openLastVisit.click();
  await expect(settingsCard).toBeVisible();
  await expect(settingsCard.getByTestId("previous-treatment-cautions")).toHaveCount(0);
  await expect(cautions).toHaveCount(1);
  await lastVisit.getByRole("button", { name: "Close", exact: true }).click();
  await expect(cautions).toBeVisible();
  await expect(settingsCard).toBeHidden();
  const note = async () => (await sql<{ n: string | null }>(`select next_session_note as n from public.sessions where id = $1`, [sessionId]))[0]?.n;
  await setView(page, "new");
  const box = page.getByPlaceholder(/Upper lip: start lower/);
  await box.fill("from New: start lower, check sensitivity");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect.poll(note, { timeout: T }).toBe("from New: start lower, check sensitivity");
  await page.goto(url);
  await setView(page, "current");
  await expect(page.getByPlaceholder(/Upper lip: start lower/)).toHaveValue("from New: start lower, check sensitivity", { timeout: T });
  await page.getByPlaceholder(/Upper lip: start lower/).fill("from Current: keep the same settings");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect.poll(note, { timeout: T }).toBe("from Current: keep the same settings");
  await page.goto(url);
  await setView(page, "new");
  await expect(page.getByPlaceholder(/Upper lip: start lower/)).toHaveValue("from Current: keep the same settings", { timeout: T });
  await expectTouchFloorAndNoOverflow(page, "new, next-visit note");
});
test("outside the machine rollout, practitioners have their own view preference and receptionists cannot open the chart", async ({ page }) => {
  test.setTimeout(240_000);
  const seed = await seedE2eStudio();
  expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(await machineRolloutOnForAll());
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  const member = await seedE2eMember(seed);
  const ownerView = await storedView(seed.ownerEmail);
  await loginByMagicLink(page, member.email);
  await page.goto(url);
  await expect(page.getByTestId("charting-view-toggle")).toBeVisible({ timeout: T });
  for (const view of ["current", "new"] as const) {
    await setView(page, view);
    await expect(sessionPaymentRegion(page), `${view}: no payment region for a practitioner (the owner positive control is in the payment-lane spec)`).toHaveCount(0);
    await expect(page.getByRole("button", { name: /review card charge|run charge/i }), `${view}: no charge controls`).toHaveCount(0);
    expect(await page.getByTestId("charting-view-root").innerText(), `${view}: no price shown`).not.toMatch(/\$\s?\d/);
    await expectTouchFloorAndNoOverflow(page, `${view}, practitioner`);
  }
  await expect.poll(() => storedView(member.email), { timeout: T }).toBe("new");
  expect(await storedView(seed.ownerEmail)).toBe(ownerView);
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
  const r = await seedNoStudioAuthUser();
  const uid = (await sql<{ id: string }>(`select id from auth.users where lower(email) = lower($1)`, [r.email]))[0]!.id;
  await sql(`insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1, $2, 'Synthetic Front Desk', true)`, [seed.studioId, uid]);
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(r.email);
  const seen = await listMessageIds(r.email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  await page.goto(await waitForMagicLink(r.email, E2E_APP_ORIGIN, { excludeIds: seen }));
  await page.waitForURL(/\/desk/, { timeout: 30_000 });
  await page.goto(url);
  await page.waitForURL(/\/no-access/, { timeout: 30_000 });
  await expect(page.getByTestId("charting-view-toggle")).toHaveCount(0);
});
});
