import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { chartingRolloutEnabledFor, seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
import { showMachinePanel } from "./helpers/machine-panel";
const T = 20_000;
test.use({ video: process.env.HONE_E2E_RECORD === "1" ? "on" : "off" });
async function seedStudio() {
  const seed = await seedE2eStudio();
  expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(true);
  const member = await seedE2eMember(seed, { chartingView: "current" });
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [clientId, seed.studioId, `Synthetic Client ${seed.studioId.slice(0, 4)}`, `client-${seed.studioId.slice(0, 8)}@example.test`]);
  for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === "dectro-apilus:xcell-pur")) {
    await publishMachineContractFixture(c);
  }
  const unitId = randomUUID();
  await sql(`insert into public.studio_machines (id, studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,'dectro-apilus:xcell-pur',1,$3)`, [unitId, seed.studioId, "xCell (synthetic studio)"]);
  const oldSession = randomUUID();
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,(select id from public.practitioners where studio_id=$2 limit 1),'electrolysis', now() - interval '30 days')`, [oldSession, seed.studioId, clientId]);
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, mode, energy_level, primary_area) values ($1,$2,$3,1,'thermo',7,'Upper lip')`, [randomUUID(), seed.studioId, oldSession]);
  return { seed, member, clientId, unitId };
}
async function startSession(page: Page, clientId: string): Promise<string> {
  await page.goto(`/clients/${clientId}/sessions/new`);
  await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
  await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
  return page.url().match(/sessions\/([0-9a-f-]{36})/)![1]!;
}
const blocksOf = (sessionId: string) =>
  sql<{ id: string; mode: string | null; machine_profile_id: string | null; studio_machine_id: string | null; machine_mode_key: string | null; energy_level: string | null; minutes_performed: number | null }>(
    `select id, mode, machine_profile_id, studio_machine_id, machine_mode_key, energy_level::text as energy_level, minutes_performed
       from public.session_blocks where session_id=$1 and deleted_at is null order by sort_order`,
    [sessionId],
  );
const readingsOf = async (blockId: string) =>
  Object.fromEntries(
    (await sql<{ k: string; v: string | null; t: string | null }>(
      `select coalesce(stage_key || '.', '') || field_key as k, value_numeric::text as v, value_text as t from public.treatment_setup_readings where session_block_id=$1`,
      [blockId],
    )).map((r) => [r.k, r.v ?? r.t]),
  );
const entryOf = async (blockId: string) =>
  (await sql<Record<string, unknown>>(
    `select energy_level, thermolysis_intensity_percent, thermolysis_duration_seconds, galvanic_ma, galvanic_duration_seconds, units_of_lye, pulse_count
       from public.electrolysis_entries where block_id=$1 and deleted_at is null order by created_at asc limit 1`,
    [blockId],
  ))[0] ?? null;
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw, `no horizontal overflow (scrollWidth ${sw} vs clientWidth ${cw})`).toBeLessThanOrEqual(cw);
}
const pill = (page: Page, label: string) => page.locator("button", { hasText: new RegExp(`^${label}$`) }).and(page.locator(":not([data-testid^='machine-mode-'])")).first();
const draft = (page: Page) => page.getByTestId("machine-setting-draft").locator("input");
const modality = (page: Page) => page.getByTestId("modality-select");
// With the machine switches on the only machine is chosen already and shown as plain text.
async function chooseXcell(page: Page) {
  const single = page.getByTestId("machine-single");
  await expect(single.or(page.getByTestId("machine-select")).first()).toBeVisible({ timeout: T });
  if (await single.isVisible()) await expect(single).toHaveText("Apilus xCell Pur");
  else await page.getByTestId("machine-select").selectOption("legacy:xcell");
}
async function chooseMultiplex(page: Page) {
  if ((await page.locator('[data-testid="modality-select"] option[value="Multiplex"]').count()) === 0) await pill(page, "Thermolysis").click();
  await modality(page).selectOption("Multiplex");
}
const V = { el: "12", slowDur: "1.85", slowInt: "30", flashDur: "0.033", flashInt: "60", pulses: "3" };
test.describe("press Save right after the MultiPlex pick", () => {
  test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== "chromium", "chromium project only"); });
  test("MultiPlex, Blend, MultiPlex again, then Save: the saved area has no legacy mode and no legacy readings", async ({ page }) => {
    const s = await seedStudio();
    await loginByMagicLink(page, s.member.email);
    const sessionId = await startSession(page, s.clientId);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await showMachinePanel(page, T);
    await chooseXcell(page);
    await pill(page, "Thermolysis").click();
    await page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first().fill("42");
    let asked = 0;
    page.on("request", (req) => { if (req.method() === "POST" && req.headers()["next-action"]) asked += 1; });
    await chooseMultiplex(page);
    await expect(page.getByTestId("machine-setting-draft")).toBeVisible({ timeout: T });
    expect(asked, "a pick on a new area asks the server for nothing, so Save has no pending pick to wait for").toBe(0);
    await pill(page, "Blend").click();
    await chooseMultiplex(page);
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByTestId("laterality-Chin-left").click();
    expect((await blocksOf(sessionId)).length, "nothing is written before Save").toBe(0);
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
    await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T * 2 }).toBe(1);
    const saved = blocks[0]!;
    const entry = await entryOf(saved.id);
    expect(saved.mode, "no legacy mode on the saved area (Blend must not leak in)").toBeNull();
    expect(saved.energy_level).toBeNull();
    const { pulse_count: _default, ...legacy } = entry ?? {};
    for (const [k, v] of Object.entries(legacy)) expect(v, `legacy entry column ${k} is empty (the 42 and Blend never reach the record)`).toBeNull();
    expect(entry?.pulse_count, "the legacy pulse_count is only the database default").toBe(1);
    expect(Object.keys(await readingsOf(saved.id)), "no native readings were entered, so none are recorded").toHaveLength(0);
  });
});
const DEVICES = [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, only: "chromium" },
  { name: "iPhone-size 390 (Chromium emulation)", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, only: "chromium" },
  { name: "iPhone 13 (WebKit emulation)", viewport: null, isMobile: false, hasTouch: false, only: "webkit-iphone-visit" },
] as const;
for (const device of DEVICES) {
  test.describe(`one MultiPlex visit, ${device.name}`, () => {
    if (device.viewport) test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== device.only, `runs in the ${device.only} project`); });
    test("type, switch away and back, save, reopen, history, next visit", async ({ page }) => {
      const s = await seedStudio();
      await loginByMagicLink(page, s.member.email);
      const sessionId = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await showMachinePanel(page, T);
      await chooseXcell(page);
      await pill(page, "Thermolysis").click();
      const legacyIntensity = page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first();
      await legacyIntensity.fill("42");
      await chooseMultiplex(page);
      await pill(page, "Blend").click();
      await pill(page, "Thermolysis").click();
      await expect(legacyIntensity).toHaveValue("42");
      await chooseMultiplex(page);
      await expect(page.getByRole("region", { name: "Treatment readings" }).getByTestId("machine-setting-draft")).toBeVisible({ timeout: T });
      const inputs = draft(page);
      await expect(inputs).toHaveCount(7);
      await expect(page.getByTestId("reading-displayed_ul"), "HON-8: new entry does not offer UL").toHaveCount(0);
      const region = page.getByRole("region", { name: "Treatment readings" });
      await expect(region.getByTestId("machine-setting-draft")).toHaveCount(1);
      await expect(page.getByTestId("machine-setting-draft")).toHaveCount(1);
      await expect(region.getByTestId("machine-setting-draft").locator("input")).toHaveCount(7);
      await expect(page.getByTestId("machine-first-panel").getByTestId("machine-setting-draft")).toHaveCount(0);
      const modeY = (await modality(page).boundingBox())!.y;
      const regionY = (await region.boundingBox())!.y;
      const firstInputY = (await inputs.nth(0).boundingBox())!.y;
      expect(regionY, "the Treatment readings region is below the Mode buttons").toBeGreaterThan(modeY);
      expect(firstInputY, "the first reading is inside and below the Treatment readings heading").toBeGreaterThan(regionY);
      await page.getByTestId("reading-displayed_el").fill(V.el);
      await page.getByTestId("reading-slow_thermolysis_duration").fill(V.slowDur);
      await page.getByTestId("reading-slow_thermolysis_intensity").fill(V.slowInt);
      await page.getByTestId("reading-snap_duration").fill(V.flashDur);
      await page.getByTestId("reading-snap_intensity").fill(V.flashInt);
      await page.getByTestId("reading-snap_count").fill(V.pulses);
      await pill(page, "Blend").click();
      await chooseMultiplex(page);
      await expect(page.getByTestId("reading-slow_thermolysis_duration")).toHaveValue(V.slowDur);
      await expect(page.getByTestId("reading-snap_duration")).toHaveValue(V.flashDur);
      await expect(page.getByTestId("reading-snap_count")).toHaveValue(V.pulses);
      await expect(page.getByTestId("reading-snap_interval")).toHaveValue("");
      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await page.getByTestId("laterality-Chin-left").click();
      await noOverflow(page);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blocks: Awaited<ReturnType<typeof blocksOf>> = [];
      await expect.poll(async () => (blocks = await blocksOf(sessionId)).length, { timeout: T }).toBe(1);
      const blockId = blocks[0]!.id;
      expect(blocks[0], "saved under the xCell Pur unit and MultiPlex, no legacy mode").toMatchObject({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: s.unitId, machine_mode_key: "multiplex", mode: null, energy_level: null });
      await expect.poll(async () => Object.keys(await readingsOf(blockId)).length, { timeout: T }).toBeGreaterThan(0);
      const r = await readingsOf(blockId);
      expect(r["slow_thermolysis.slow_thermolysis_duration"], "exact decimal, 2 dp").toBe("1.85");
      expect(r["snap.snap_duration"], "exact decimal, 3 dp").toBe("0.033");
      expect(r["snap.snap_count"], "the pulse count actually entered").toBe("3");
      expect(r["slow_thermolysis.slow_thermolysis_intensity"]).toBe("30");
      expect(r["snap.snap_intensity"]).toBe("60");
      expect(r["displayed_el"]).toBe("12");
      expect("displayed_ul" in r, "new entry never records a UL (HON-8)").toBe(false);
      expect("snap.snap_interval" in r, "a blank optional interval stores no reading (never 0)").toBe(false);
      const entry = await entryOf(blockId);
      const { pulse_count: legacyPulseDefault, ...legacyReadings } = entry ?? {};
      for (const [k, v] of Object.entries(legacyReadings)) expect(v, `legacy column ${k} carries nothing typed under Thermolysis (the 42)`).toBeNull();
      expect(legacyPulseDefault, "the legacy pulse_count is the database default, not the MultiPlex count").toBe(1);
      const legacyBlockId = randomUUID();
      await sql(
        `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, machine_profile_id)
         select $1, studio_id, session_id, 99, 'Cheek', 'left', 'thermo', 'dectro-apilus:xcell' from public.session_blocks where id = $2`,
        [legacyBlockId, blockId],
      );
      await sql(
        `insert into public.electrolysis_entries (session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds, pulse_count)
         values ($1, $2, 'Cheek', array['Cheek'], 'thermo', 40, 2, 4)`,
        [sessionId, legacyBlockId],
      );
      await page.reload();
      const card = page.getByTestId(`area-section-${blockId}`);
      await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
      await expect(card).toContainText("1.85");
      await expect(card).toContainText("0.033");
      await expect(card).toContainText(/Pulse count\s*3/);
      await expect(card).not.toContainText("No readings recorded");
      await expect(card).not.toContainText(/\b1 pulse\b/);
      const legacyCard = page.getByTestId(`area-section-${legacyBlockId}`);
      await expect(legacyCard).toContainText("4 pulses", { timeout: T });
      await expect(legacyCard.getByTestId("machine-recorded-setups")).toHaveCount(0);
      await page.evaluate(() => {
        const w = window as unknown as { __maxEditors: number };
        w.__maxEditors = 0;
        const count = () => { w.__maxEditors = Math.max(w.__maxEditors, document.querySelectorAll('section[aria-label="Treatment readings"] [data-testid="machine-recorded-setups"], [data-testid="machine-first-panel"] [data-testid="machine-recorded-setups"], [data-testid="machine-setting-draft"]').length); };
        new MutationObserver(count).observe(document.body, { childList: true, subtree: true });
      });
      await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
      await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => (window as unknown as { __maxEditors: number }).__maxEditors), "never two editors at once, even while the host is being set").toBeLessThanOrEqual(1);
      await expect(page.getByTestId("machine-first-panel").getByTestId("machine-setting-draft")).toHaveCount(0);
      await expect(page.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
      const recorded = page.getByTestId("machine-recorded-setups");
      await expect(recorded).toContainText("1.85");
      await expect(recorded).toContainText("0.033");
      await expect(recorded).toContainText("3");
      await noOverflow(page);
      await page.goto(`/clients/${s.clientId}?tab=overview`);
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
      await expect(page.locator("body")).toContainText("Left Chin", { timeout: T });
      await expect(page.getByTestId("last-visit-machine-settings")).toContainText(/Pulse count\s*3/);
      await expect(page.locator("body")).not.toContainText(/\b\d+ pulses?\b/i);
      await page.goto(`/clients/${s.clientId}?tab=notes`);
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
      await expect(page.getByRole("heading").first()).toBeVisible({ timeout: T });
      await expect(page.locator("body")).not.toContainText(/\bpulses?\b/i);
      await page.goto(`/clients/${s.clientId}/sessions/${sessionId}`);
      await sql("update public.sessions set started_at = now() - interval '2 hours' where id = $1", [sessionId]);
      const next = await startSession(page, s.clientId);
      await page.getByTestId("add-settings-block-cta").click({ timeout: T });
      await showMachinePanel(page, T);
      await expect(page.getByTestId("machine-prior-setup")).toContainText("1.85", { timeout: T });
      await expect(page.getByTestId("machine-prior-setup")).toContainText("0.033");
      await expect(page.locator("body")).not.toContainText(/\b1 pulse\b/);
      expect((await blocksOf(next)).length, "nothing is written for the new visit until it is entered").toBe(0);
      await noOverflow(page);
    });
  });
}
