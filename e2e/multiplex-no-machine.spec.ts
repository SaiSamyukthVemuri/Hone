import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { chartingRolloutEnabledFor, seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
import { showMachinePanel } from "./helpers/machine-panel";
const DECLARE_NOTHING = (() => {}) as unknown as typeof test;
const T = 20_000;
test.use({ video: process.env.HONE_E2E_RECORD === "1" ? "on" : "off" });
async function seedZeroMachineStudio() {
  const seed = await seedE2eStudio();
  expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(true);
  const member = await seedE2eMember(seed, { chartingView: "current" });
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientId, seed.studioId, `Synthetic Client ${seed.studioId.slice(0, 4)}`, `client-${seed.studioId.slice(0, 8)}@example.test`]);
  for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === "dectro-apilus:xcell-pur")) {
    await publishMachineContractFixture(c);
  }
  const machines = await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [seed.studioId]);
  expect(machines[0]!.n, "the studio starts with ZERO machines of any kind").toBe(0);
  return { seed, member, clientId };
}
async function startSession(page: Page, clientId: string): Promise<string> {
  await page.goto(`/clients/${clientId}/sessions/new`);
  await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
  await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
  return page.url().match(/sessions\/([0-9a-f-]{36})/)![1]!;
}
const blocksOf = (sessionId: string) =>
  sql<{ id: string; mode: string | null; machine_profile_id: string | null; studio_machine_id: string | null; machine_mode_key: string | null }>(
    `select id, mode, machine_profile_id, studio_machine_id, machine_mode_key from public.session_blocks where session_id=$1 and deleted_at is null order by sort_order`,
    [sessionId],
  );
const readingsOf = async (blockId: string) =>
  Object.fromEntries(
    (await sql<{ k: string; v: string | null; t: string | null }>(
      `select coalesce(stage_key || '.', '') || field_key as k, value_numeric::text as v, value_text as t from public.treatment_setup_readings where session_block_id=$1`,
      [blockId],
    )).map((r) => [r.k, r.v ?? r.t]),
  );
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw, `no horizontal overflow (scrollWidth ${sw} vs clientWidth ${cw})`).toBeLessThanOrEqual(cw);
}
const pill = (page: Page, label: string) => page.locator("button", { hasText: new RegExp(`^${label}$`) }).and(page.locator(":not([data-testid^='machine-mode-'])")).first();
const draft = (page: Page) => page.getByTestId("machine-setting-draft").locator("input");
const modality = (page: Page) => page.getByTestId("modality-select");
const chart = (page: Page) => page.getByTestId("charting-view-root");
async function switchChartingView(page: Page, view: "current" | "new") {
  const toggle = page.getByTestId("charting-view-toggle");
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(chart(page)).toHaveAttribute("data-charting-view", view, { timeout: T });
  await expect(toggle).toHaveAttribute("aria-checked", String(view === "new"));
}
async function chooseMultiplex(page: Page) {
  if ((await page.locator('[data-testid="modality-select"] option[value="Multiplex"]').count()) === 0) await pill(page, "Thermolysis").click();
  await modality(page).selectOption("Multiplex");
}
async function fillDraft(page: Page) {
  for (const [index, value] of Object.values(V).entries()) await page.getByTestId(`reading-${READING_KEYS[index]}`).fill(value);
}
async function expectXcellUnderMultiplex(page: Page, shown: "plain text" | "list") {
  const panel = page.getByTestId("machine-first-panel");
  await expect(panel.getByTestId("machine-chosen")).toContainText("Apilus xCell Pur · MultiPlex", { timeout: T });
  if (shown === "plain text") {
    await expect(panel.getByTestId("machine-single")).toHaveText("Apilus xCell Pur");
    await expect(panel.getByTestId("machine-select")).toHaveCount(0);
  } else {
    await expect(panel.getByTestId("machine-select")).toHaveValue("legacy:xcell");
    await expect(panel.getByTestId("machine-select").locator("option:checked")).toHaveText("Apilus xCell Pur");
    await expect(panel.getByTestId("machine-single")).toHaveCount(0);
  }
  await expect(panel).not.toContainText("Machine not specified");
}
async function saveSecondMultiplex(page: Page, sessionId: string, unitId: string) {
  await chooseMultiplex(page);
  await expect(draft(page)).toHaveCount(7, { timeout: T });
  await fillDraft(page);
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await page.getByTestId("laterality-Chin-left").click();
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  await expect.poll(async () => (await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
  expect((await blocksOf(sessionId))[0], "the next visit is stored on the same machine").toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: unitId, machine_mode_key: "multiplex", mode: null });
}
async function openAreaWithPendingMachineLoad(page: Page, clientId: string, sessionId: string) {
  // Machines loads when the area opens. MultiPlex joins that same request.
  const response = Promise.withResolvers<"continue" | "abort">();
  let intercepted = false;
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async route => {
    const req = route.request();
    if (intercepted || req.method() !== "POST" || !req.headers()["next-action"]) return route.fallback();
    const body = req.postData();
    if (!body?.startsWith("[{")) return route.fallback();
    const [input] = JSON.parse(body);
    if (input.clientId !== clientId || input.sessionId !== sessionId || input.blockId !== null) return route.fallback();
    intercepted = true;
    if (await response.promise === "abort") return route.abort("failed");
    await route.continue();
  });
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect.poll(() => intercepted, { timeout: T }).toBe(true);
  return response.resolve;
}
const V = { el: "12", slowDur: "1.85", slowInt: "30", flashDur: "0.033", flashInt: "60", pulses: "3" };
const READING_KEYS = ["displayed_el", "slow_thermolysis_duration", "slow_thermolysis_intensity", "snap_duration", "snap_intensity", "snap_count"] as const;
async function reopenAndRecall(page: Page, s: { clientId: string; seed: { studioId: string } }, sessionId: string, blockId: string) {
  await expect.poll(async () => Object.keys(await readingsOf(blockId)).length, { timeout: T }).toBeGreaterThan(0);
  const r = await readingsOf(blockId);
  expect(r["slow_thermolysis.slow_thermolysis_duration"]).toBe("1.85");
  expect(r["snap.snap_duration"]).toBe("0.033");
  expect(r["snap.snap_count"]).toBe("3");
  expect("displayed_ul" in r, "blank stays blank").toBe(false);
  await page.reload();
  const card = page.getByTestId(`area-section-${blockId}`);
  await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
  await expect(card).toContainText("1.85");
  await expect(card).toContainText("0.033");
  await expect(card).toContainText(/Pulse count\s*3/);
  await expect(async () => {
    await page.getByTestId(`edit-area-${blockId}`).click({ timeout: 3000 });
    await expect(modality(page)).toHaveValue("Multiplex", { timeout: 3000 });
  }).toPass({ timeout: T });
  await expect(page.getByTestId("machine-recorded-setups")).toContainText("0.033");
  await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
  await sql("update public.sessions set started_at = now() - interval '2 hours' where id = $1", [sessionId]);
  const next = await startSession(page, s.clientId);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await showMachinePanel(page, T);
  await expect(page.getByTestId("machine-prior-setup")).toContainText("1.85", { timeout: T });
  await expect(page.getByTestId("machine-prior-setup")).toContainText("0.033");
  expect((await blocksOf(next)).length, "nothing is written for the new visit").toBe(0);
}
const DEVICES = [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, only: "chromium" },
  { name: "iPhone-size 390 (Chromium emulation)", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, only: "chromium" },
  { name: "iPhone 13 (WebKit emulation)", viewport: null, isMobile: false, hasTouch: false, only: "webkit-iphone-visit" },
] as const;
for (const device of DEVICES) {
  test.describe(`MultiPlex with no registered machine, ${device.name}`, () => {
    if (device.viewport) test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    const narrowOnly: typeof test = device.name !== "desktop 1280" ? test : DECLARE_NOTHING;
    test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== device.only, `runs in the ${device.only} project`); });
    test("MultiPlex draft survives Classic and New, saves, reopens and recalls on the next visit", async ({ page }) => {
      const s = await seedZeroMachineStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
      await expect(page.getByTestId("machine-single"), "the studio's only machine, chosen from the start").toHaveText("Apilus xCell Pur", { timeout: T });
      await expect(page.getByTestId("mode-multiplex")).toHaveCount(0);
      for (const m of ["Thermolysis", "Blend", "Galvanic"]) await expect(pill(page, m)).toBeVisible();
      await pill(page, "Thermolysis").click();
      await expect(modality(page).locator('option[value="Multiplex"]')).toHaveText("MultiPlex");
      await pill(page, "Blend").click();
      await expect(modality(page).locator('option[value="Multiplex"]'), "Blend has no MultiPlex").toHaveCount(0);
      await expect(chart(page)).toHaveAttribute("data-charting-view", "current");
      await pill(page, "Thermolysis").click();
      const legacyIntensity = page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first();
      await legacyIntensity.fill("42");
      await chooseMultiplex(page);
      await expect(modality(page)).toHaveValue("Multiplex", { timeout: T });
      await pill(page, "Blend").click();
      await pill(page, "Thermolysis").click();
      await expect(legacyIntensity).toHaveValue("42");
      await chooseMultiplex(page);
      const region = page.getByRole("region", { name: "Treatment readings" });
      await expect(region.getByTestId("machine-setting-draft")).toBeVisible({ timeout: T });
      await expect(page.getByTestId("machine-setting-draft")).toHaveCount(1);
      await expect(draft(page)).toHaveCount(7);
      await expect(page.getByTestId("machine-first-panel").getByTestId("machine-setting-draft")).toHaveCount(0);
      await expectXcellUnderMultiplex(page, "plain text");
      const inputs = draft(page);
      await page.getByTestId("reading-displayed_el").fill(V.el);
      await page.getByTestId("reading-slow_thermolysis_duration").fill(V.slowDur);
      await page.getByTestId("reading-slow_thermolysis_intensity").fill(V.slowInt);
      await page.getByTestId("reading-snap_duration").fill(V.flashDur);
      await page.getByTestId("reading-snap_intensity").fill(V.flashInt);
      await page.getByTestId("reading-snap_count").fill(V.pulses);
      for (const view of ["new", "current"] as const) {
        await switchChartingView(page, view);
        await expect(modality(page)).toHaveValue("Multiplex");
        await expect(inputs).toHaveCount(7);
        for (const [index, value] of Object.values(V).entries()) await expect(page.getByTestId(`reading-${READING_KEYS[index]}`)).toHaveValue(value);
        expect(await blocksOf(sessionId)).toHaveLength(0);
        await noOverflow(page);
      }
      await pill(page, "Blend").click();
      await chooseMultiplex(page);
      await expect(page.getByTestId("reading-slow_thermolysis_duration")).toHaveValue(V.slowDur);
      await expect(page.getByTestId("reading-snap_count")).toHaveValue(V.pulses);
      await expect(page.getByTestId("reading-displayed_ul"), "HON-8: no UL input").toHaveCount(0);
      await expect(page.getByTestId("reading-snap_interval")).toHaveValue("");
      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await page.getByTestId("laterality-Chin-left").click();
      await noOverflow(page);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      const blockId = blocks[0]!.id;
      expect(blocks[0], "saved as xCell Pur MultiPlex, no legacy mode").toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex", mode: null });
      const unit = await sql<{ id: string; display_name: string; is_unspecified: boolean }>(`select id, display_name, is_unspecified from public.studio_machines where studio_id=$1`, [s.seed.studioId]);
      expect(unit, "exactly one placeholder row, and it is the block's unit").toHaveLength(1);
      expect(unit[0]).toMatchObject({ display_name: "Machine not specified", is_unspecified: true });
      expect(blocks[0]!.studio_machine_id).toBe(unit[0]!.id);
      await expect.poll(async () => Object.keys(await readingsOf(blockId)).length, { timeout: T }).toBeGreaterThan(0);
      const r = await readingsOf(blockId);
      expect(r["slow_thermolysis.slow_thermolysis_duration"]).toBe("1.85");
      expect(r["snap.snap_duration"]).toBe("0.033");
      expect(r["snap.snap_count"], "the pulse count actually entered").toBe("3");
      expect(r["displayed_el"]).toBe("12");
      expect("displayed_ul" in r, "blank UL stays blank").toBe(false);
      expect("snap.snap_interval" in r, "blank interval stays blank").toBe(false);
      await page.reload();
      const card = page.getByTestId(`area-section-${blockId}`);
      await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
      await expect(card).toContainText("1.85");
      await expect(card).toContainText(/Pulse count\s*3/);
      await expect(card).not.toContainText(/\b1 pulse\b/);
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
      await expect(modality(page)).toHaveValue("Multiplex");
      await expect(page.getByTestId("machine-recorded-setups")).toContainText("0.033");
      await expectXcellUnderMultiplex(page, "list");
      await noOverflow(page);
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await sql("update public.sessions set started_at = now() - interval '2 hours' where id = $1", [sessionId]);
      const next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await showMachinePanel(page, T);
      await expect(page.getByTestId("machine-prior-setup")).toContainText("1.85", { timeout: T });
      await expect(page.getByTestId("machine-prior-setup")).toContainText(/3/);
      await expect(page.getByTestId("machine-single"), "the next visit starts on the same machine").toHaveText("Apilus xCell Pur", { timeout: T });
      await expect(page.getByTestId("machine-first-panel")).not.toContainText("Machine not specified");
      expect((await blocksOf(next)).length, "nothing is written for the new visit until it is entered").toBe(0);
      await saveSecondMultiplex(page, next, unit[0]!.id);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [s.seed.studioId]))[0]!.n, "still one placeholder row").toBe(1);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1 and not is_unspecified`, [s.seed.studioId]))[0]!.n, "still zero registered machines").toBe(0);
      await noOverflow(page);
    });
    narrowOnly("beside a Senior the machine is a list: the xCell picked there keeps its name through save, reopen and the next visit", async ({ page }) => {
      const s = await seedZeroMachineStudio();
      for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === "dectro-apilus:senior-3g")) await publishMachineContractFixture(c);
      const senior = randomUUID();
      await sql(`insert into public.studio_machines (id, studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,'dectro-apilus:senior-3g',3,$3)`, [senior, s.seed.studioId, "Senior (synthetic studio)"]);
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      const select = page.getByTestId("machine-select");
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await expect(select, "a new studio starts on the machine it registered").toHaveValue(senior, { timeout: T });
      await expect(select.locator("option")).toHaveText(["Choose machine…", "Senior (synthetic studio) · Apilus Senior 3G", "Apilus xCell Pur"]);
      await expect(page.getByTestId("machine-single")).toHaveCount(0);
      await select.selectOption("legacy:xcell");
      await expect(page.getByTestId("machine-legacy-chosen")).toContainText("Apilus xCell Pur", { timeout: T });
      await chooseMultiplex(page);
      await expect(draft(page)).toHaveCount(7, { timeout: T });
      await expectXcellUnderMultiplex(page, "list");
      await fillDraft(page);
      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await page.getByTestId("laterality-Chin-left").click();
      await noOverflow(page);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      const units = await sql<{ id: string }>(`select id from public.studio_machines where studio_id=$1 and is_unspecified`, [s.seed.studioId]);
      expect(units, "one placeholder row for the xCell nobody registered").toHaveLength(1);
      expect(blocks[0]).toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: units[0]!.id, machine_mode_key: "multiplex", mode: null });
      await page.reload();
      await page.getByTestId(`edit-area-${blocks[0]!.id}`).click({ timeout: T });
      await expectXcellUnderMultiplex(page, "list");
      await noOverflow(page);
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await sql("update public.sessions set started_at = now() - interval '2 hours' where id = $1", [sessionId]);
      const next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await expect(select, "one visit on the xCell is no sign that the studio charts on it").toHaveValue(senior, { timeout: T });
      await select.selectOption("legacy:xcell");
      await saveSecondMultiplex(page, next, units[0]!.id);
    });
    narrowOnly("pressing Save right after picking MultiPlex never saves a legacy area", async ({ page }) => {
      const s = await seedZeroMachineStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      const finishLoad = await openAreaWithPendingMachineLoad(page, s.clientId, sessionId);
      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await page.getByTestId("laterality-Chin-left").click();
      await pill(page, "Thermolysis").click();
      await page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first().fill("42");
      await chooseMultiplex(page);
      const save = page.getByTestId("save-treatment-area");
      await expect(save).toHaveText("Loading MultiPlex…");
      await expect(save).toBeDisabled();
      await save.click({ force: true, timeout: T });
      expect(await blocksOf(sessionId), "no area was written by the early Save").toHaveLength(0);
      finishLoad("continue");
      await expect(modality(page)).toHaveValue("Multiplex", { timeout: T });
      await expect(page.getByTestId("save-treatment-area")).toBeEnabled({ timeout: T });
      await expect(draft(page)).toHaveCount(7, { timeout: T });
      await page.getByTestId("reading-displayed_el").fill("12");
      await page.getByTestId("reading-slow_thermolysis_duration").fill(V.slowDur);
      await page.getByTestId("reading-slow_thermolysis_intensity").fill(V.slowInt);
      await page.getByTestId("reading-snap_duration").fill(V.flashDur);
      await page.getByTestId("reading-snap_intensity").fill(V.flashInt);
      await page.getByTestId("reading-snap_count").fill("3");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      expect(blocks[0], "the saved area is MultiPlex on the placeholder, no legacy mode").toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex", mode: null });
      const r = await (async () => { for (let i = 0; i < 20; i++) { const x = await readingsOf(blocks[0]!.id); if (Object.keys(x).length) return x; await page.waitForTimeout(500); } return {}; })();
      expect(r["snap.snap_count"]).toBe("3");
      expect(r["displayed_el"]).toBe("12");
      await reopenAndRecall(page, s, sessionId, blocks[0]!.id);
    });
    narrowOnly("a failed MultiPlex load saves nothing, keeps the typed values, and the retry saves as MultiPlex", async ({ page }) => {
      const s = await seedZeroMachineStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      const finishLoad = await openAreaWithPendingMachineLoad(page, s.clientId, sessionId);
      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await page.getByTestId("laterality-Chin-left").click();
      await pill(page, "Thermolysis").click();
      const intensity = page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first();
      await intensity.fill("42");
      await chooseMultiplex(page);
      await expect(page.getByTestId("save-treatment-area")).toHaveText("Loading MultiPlex…");
      finishLoad("abort");
      await expect(page.getByTestId("machine-first-trigger")).toContainText("Your machines could not be loaded", { timeout: T });
      await expect(modality(page)).not.toHaveValue("Multiplex");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      await expect(page.locator("body")).toContainText("MultiPlex could not be loaded", { timeout: T });
      expect((await blocksOf(sessionId)).length, "nothing was saved, legacy or otherwise").toBe(0);
      await expect(intensity, "the typed value is still there").toHaveValue("42");
      await chooseMultiplex(page);
      await expect(modality(page)).toHaveValue("Multiplex", { timeout: T });
      await expect(draft(page)).toHaveCount(7, { timeout: T });
      await page.getByTestId("reading-displayed_el").fill("12");
      await page.getByTestId("reading-slow_thermolysis_duration").fill(V.slowDur);
      await page.getByTestId("reading-slow_thermolysis_intensity").fill(V.slowInt);
      await page.getByTestId("reading-snap_duration").fill(V.flashDur);
      await page.getByTestId("reading-snap_intensity").fill(V.flashInt);
      await page.getByTestId("reading-snap_count").fill("3");
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      expect(blocks[0]).toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex", mode: null });
      await reopenAndRecall(page, s, sessionId, blocks[0]!.id);
    });
  });
}
test.describe("a new studio without pilot enrollment", () => {
  test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== "chromium", "chromium project only"); });
  test("offers the same MultiPlex choice in Classic and New without a registered unit", async ({ page }) => {
    const s = await seedZeroMachineStudio();
    await loginByMagicLink(page, s.member.email);
    await startSession(page, s.clientId);
    await expect(chart(page)).toHaveAttribute("data-charting-view", "current");
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await pill(page, "Thermolysis").click();
    await expect(modality(page).locator('option[value="Multiplex"]')).toHaveCount(1, { timeout: T });
    await expect(page.getByTestId("mode-multiplex")).toHaveCount(0);
    await switchChartingView(page, "new");
    await expect(modality(page).locator('option[value="Multiplex"]')).toHaveCount(1);
    await expect(page.getByTestId("mode-multiplex")).toHaveCount(0);
    await switchChartingView(page, "current");
    await expect(modality(page).locator('option[value="Multiplex"]')).toHaveCount(1);
  });
});
for (const device of [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, only: "chromium" },
  { name: "iPhone 13 (WebKit emulation)", viewport: null, only: "webkit-iphone-visit" },
] as const) {
  test.describe(`the three existing modes in a studio with no machine, ${device.name}`, () => {
    if (device.viewport) test.use({ viewport: device.viewport });
    test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== device.only, `runs in the ${device.only} project`); });
    test("Thermolysis, Blend and Galvanic areas save on the studio's xCell, reopen unchanged, and register no machine", async ({ page }) => {
      const s = await seedZeroMachineStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      const num = (n: string) => page.getByRole("spinbutton", { name: n, exact: true });
      const saveArea = async (area: string, side: string, mode: string, fill: () => Promise<void>, expected: number) => {
        await page.getByTestId("add-settings-block-cta").click({ timeout: T });
        await expect(page.getByTestId("machine-single")).toHaveText("Apilus xCell Pur", { timeout: T });
        await pill(page, mode).click({ timeout: T });
        await fill();
        await page.getByRole("button", { name: area, exact: true }).click();
        await page.getByTestId(`laterality-${area}-${side}`).click();
        await page.getByTestId("save-treatment-area").click({ timeout: T });
        await expect.poll(async () => (await blocksOf(sessionId)).length, { timeout: T }).toBe(expected);
        await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
      };
      await saveArea("Chin", "left", "Thermolysis", async () => {
        await num("Energy level (EL)").fill("42");
        await num("Thermolysis duration (s)").fill("0.5");
        await num("Thermolysis intensity %").fill("30");
      }, 1);
      await saveArea("Cheeks", "left", "Blend", async () => {
        await num("Energy level (EL)").fill("35");
        await num("Units of lye (UL)").fill("25.5");
        await num("Galvanic duration (s)").fill("8");
        await num("Galvanic mA").fill("0.74");
        await num("Thermolysis duration (s)").fill("0.733");
        await num("Thermolysis intensity %").fill("20");
      }, 2);
      await saveArea("Upper lip", "left", "Galvanic", async () => {
        await num("Galvanic duration (s)").fill("9");
        await num("Galvanic mA").fill("0.5");
      }, 3);
      const blocks = await blocksOf(sessionId);
      for (const b of blocks) expect(b, "the xCell is recorded, and no unit is attached").toMatchObject({ studio_machine_id: null, machine_profile_id: "dectro-apilus:xcell", machine_mode_key: null });
      expect(blocks.map((b) => b.mode)).toEqual(["thermo", "blend", "galv"]);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [s.seed.studioId]))[0]!.n, "no placeholder or any machine row was created").toBe(0);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.treatment_setup_readings where session_block_id = any($1)`, [blocks.map((b) => b.id)]))[0]!.n, "no native readings for legacy modes").toBe(0);
      await page.reload();
      const reopen = async (id: string) => {
        await page.getByTestId(`edit-area-${id}`).click({ timeout: T });
      };
      await reopen(blocks[0]!.id);
      await expect(num("Thermolysis intensity %")).toHaveValue("30", { timeout: T });
      await expect(num("Thermolysis duration (s)")).toHaveValue("0.5");
      await expect(num("Energy level (EL)")).toHaveValue("42");
      await noOverflow(page);
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await reopen(blocks[1]!.id);
      await expect(num("Galvanic mA")).toHaveValue("0.74", { timeout: T });
      await expect(num("Thermolysis duration (s)")).toHaveValue("0.733");
      await expect(num("Units of lye (UL)")).toHaveValue("25.5");
      await expect(num("Energy level (EL)")).toHaveValue("35");
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await reopen(blocks[2]!.id);
      await expect(num("Galvanic mA")).toHaveValue("0.5", { timeout: T });
      await expect(num("Galvanic duration (s)")).toHaveValue("9");
      await noOverflow(page);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.studio_machines where studio_id=$1`, [s.seed.studioId]))[0]!.n, "reopening created nothing").toBe(0);
    });
  });
}
