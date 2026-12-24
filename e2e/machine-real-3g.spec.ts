import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { MACHINE_CATALOGUE } from "../lib/machines/catalogue";
import { modeFields } from "../lib/machines/profile-contract";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";
import { unsupportedModes } from "../lib/machines/unsupported-modes";
const T = 20_000;
const DEMO_DIR = process.env.HON8_DEMO_DIR;
const REAL_PATH = process.env.HON8_REAL_PATH === "1";
const PATH_LABEL = REAL_PATH ? "owner path" : "fast SQL shortcut";
const REAL = MACHINE_CATALOGUE.filter((p) => p.version === 3 && p.availability === "active" && p.profileId.startsWith("dectro-apilus:"));
async function shot(page: Page, name: string) {
  if (!DEMO_DIR) return;
  mkdirSync(DEMO_DIR, { recursive: true });
  await page.screenshot({ path: path.join(DEMO_DIR, `${name}.png`), fullPage: true });
}
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw, `no horizontal overflow (scrollWidth ${sw} vs clientWidth ${cw})`).toBeLessThanOrEqual(cw);
}
async function openMachinePanel(page: Page) {
  const panel = page.getByTestId("machine-first-panel");
  await expect(page.getByTestId("machine-first-trigger").or(panel)).toBeVisible({ timeout: T });
  if (!(await panel.isVisible())) {
    await page.getByTestId("machine-first-open").click({ timeout: 3000 }).catch(() => undefined);
  }
  await expect(panel).toBeVisible({ timeout: T });
}
async function openCreateForm(page: Page, clientId: string, sessionId: string) {
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({ timeout: T });
}
const blockIdOf = async (sessionId: string) =>
  (await sql<{ id: string }>(`select id from public.session_blocks where session_id=$1 and deleted_at is null order by sort_order limit 1`, [sessionId]))[0]?.id ?? "";
const storedFor = (blockId: string) => sql<{ stage_key: string | null; field_key: string; value_numeric: string | null; value_text: string | null; machine_profile_version: number; native_unit: string }>(
  `select stage_key, field_key, value_numeric::text as value_numeric, value_text, machine_profile_version, native_unit from public.treatment_setup_readings where session_block_id=$1`, [blockId]);
test.beforeAll(() => {
  expect(process.env.HONE_SYNTHETIC_MACHINE_PROFILE, "the synthetic gate must be OFF: this spec proves the REAL contracts").not.toBe("1");
  expect(REAL.map((p) => p.profileId).sort(), "the real first-slice profiles are active in the catalogue").toEqual(["dectro-apilus:junior-3g", "dectro-apilus:senior-3g"]);
});
for (const device of [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  { name: "mobile 390", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ...(process.env.HON8_IPAD === "1" ? [{ name: "ipad 810", viewport: { width: 810, height: 1080 }, isMobile: true, hasTouch: true }] : []),
]) {
  test.describe(`real 3G ${device.name}`, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    for (const profile of REAL) {
      for (const mode of profile.modes.filter((m) => m.availability === "active" && (process.env.HON8_ALL_MODES === "1" || ["flash", "blend"].includes(m.key)))) {
        test(`[${PATH_LABEL}] ${profile.model} / ${mode.key}: select, record, save, reload, history, next visit`, async ({ page }) => {
          const seed = await seedE2eStudio(undefined, { chartingView: "current" });
          const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
          const plan = planContractPublication();
          const mine = plan.publish.filter((c) => c.p_machine_profile_id === profile.profileId);
          expect(mine.map((c) => c.p_mode_key)).toContain(mode.key);
          const machineName = `${profile.model} (synthetic studio)`;
          let machineId = "";
          if (REAL_PATH) {
            await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
            await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);
            const published = await sql<{ mode_key: string }>(`select mode_key from public.machine_profile_mode_contract where machine_profile_id=$1 and machine_profile_version=3`, [profile.profileId]);
            expect(published.map((r) => r.mode_key).sort(), "run publish-machine-contracts.mjs --apply-local first").toEqual(mine.map((c) => c.p_mode_key).sort());
          } else {
            for (const c of plan.publish) {
              await publishMachineContractFixture(c);
            }
            machineId = randomUUID();
            await sql(`insert into public.studio_machines (id, studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,$3,$4,$5)`,
              [machineId, seed.studioId, profile.profileId, profile.version, machineName]);
          }
          const observations = modeFields(mode).map(({ field, stageKey }, index) => ({
            stageKey, field,
            value: field.valueKind === "choice" ? field.choices![0] : field.valueKind === "text" ? "003i"
              : (index + 1 + 27 / 10 ** field.decimals).toFixed(field.decimals),
          }));
          const tag = `${profile.profileId.split(":")[1]}-${mode.key}-${device.isMobile ? "390" : "1280"}`;
          await loginAsOwner(page, seed);
          await page.goto("/settings/machines");
          const settings = page.getByTestId("studio-machines");
          await expect(settings).toBeVisible({ timeout: T });
          const switches = settings.getByRole("switch");
          const ids = await switches.evaluateAll(els => els.map(el => el.getAttribute("data-testid")!));
          expect(ids.some(id => id.includes("synthetic:"))).toBe(false);
          expect(ids.filter(id => id.endsWith("-3g")).sort()).toEqual(["studio-machine-switch-dectro-apilus:junior-3g", "studio-machine-switch-dectro-apilus:senior-3g"]);
          const toggle = page.getByTestId(`studio-machine-switch-${profile.profileId}`);
          if (REAL_PATH) {
            await expect(toggle).not.toBeChecked();
            await settings.locator("label").filter({ has: toggle }).click();
            await shot(page, `${profile.profileId.split(":")[1]}-0-owner-turns-on`);
            await page.getByTestId("studio-machines-save").click();
            await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
            const units = await sql<{ id: string }>(`select id from public.studio_machines where studio_id=$1 and machine_profile_id=$2 and retired_at is null and not is_unspecified`, [seed.studioId, profile.profileId]);
            expect(units).toHaveLength(1);
            machineId = units[0]!.id;
          }
          await openCreateForm(page, clientId, sessionId);
          await openMachinePanel(page);
          await expect(page.getByTestId("machine-select"), "the only machine this studio has, although the stored default is still xCell").toHaveValue(machineId, { timeout: T });
          await page.getByTestId("machine-select").selectOption(machineId);
          await expect(page.getByTestId("machine-chosen")).toContainText(profile.model);
          for (const u of unsupportedModes(profile)) {
            await expect(page.getByTestId(`machine-unsupported-${u.key}`)).toContainText("unsupported, not capturable");
            await expect(page.getByTestId(`machine-mode-${u.key}`)).toHaveCount(0);
          }
          await page.getByTestId(`machine-mode-${mode.key}`).click({ timeout: T });
          await shot(page, `${tag}-1-select-mode`);
          const top = async (what: string, l: ReturnType<Page["getByTestId"]>) => {
            const box = await l.first().boundingBox();
            expect(box, `${what} is on the page`).not.toBeNull();
            return box!.y;
          };
          const areaTop = await top("Area of treatment", page.getByText(/Areas treated with these settings/i));
          expect(areaTop, "the machine choice stays above Area of treatment, as on xCell").toBeGreaterThan(await top("machine choice", page.getByTestId("machine-select")));
          expect(await top("mode choice", page.getByTestId("machine-mode-picker")), "Area of treatment is above the mode choice, as on xCell").toBeGreaterThan(areaTop);
          expect(await top("machine settings", page.getByTestId(`reading-${observations[0]!.field.key}`)), "Area of treatment is above the machine settings, as on xCell").toBeGreaterThan(areaTop);
          for (const { field, value } of observations) {
            await expect(page.getByTestId(`field-label-${field.key}`)).toHaveText(field.nativeLabel);
            const control = page.getByTestId(`reading-${field.key}`);
            if (field.valueKind === "choice") await control.selectOption(value); else await control.fill(value);
          }
          await noOverflow(page);
          await shot(page, `${tag}-2-recorded-settings`);
          await page.getByTestId("save-treatment-area").click({ timeout: T });
          let blockId = "";
          await expect.poll(async () => (blockId = await blockIdOf(sessionId)), { timeout: T }).not.toBe("");
          await expect.poll(async () => (await storedFor(blockId)).length, { timeout: T }).toBe(observations.length);
          const saved = await storedFor(blockId);
          for (const { stageKey, field, value } of observations) {
            expect(saved.find((r) => r.stage_key === stageKey && r.field_key === field.key)).toMatchObject({
              ...(field.valueKind && field.valueKind !== "number" ? { value_numeric: null, value_text: value } : { value_numeric: value, value_text: null }),
              machine_profile_version: 3, native_unit: field.unit,
            });
          }
          expect(saved.every((r) => r.machine_profile_version === 3)).toBe(true);
          await page.reload();
          await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
          await openMachinePanel(page);
          const capture = page.getByTestId("machine-recorded-setups").getByTestId("recorded-capture-g1-1");
          await expect(capture).toBeVisible({ timeout: T });
          for (const { field, value } of observations) await expect(capture).toContainText(field.valueKind === "text" ? value.trim() : value);
          await noOverflow(page);
          await shot(page, `${tag}-3-reload-history`);
          await sql("update public.sessions set started_at=now()-interval '2 hours' where client_id=$1", [clientId]);
          await page.goto(`/clients/${clientId}/sessions/new`);
          await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
          await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
          await page.getByTestId("add-settings-block-cta").click({ timeout: T });
          await openMachinePanel(page);
          await page.getByTestId("machine-select").selectOption(machineId);
          await page.getByTestId(`machine-mode-${mode.key}`).click({ timeout: T });
          const prior = page.getByTestId("machine-prior-setup");
          await expect(prior).toContainText(profile.model);
          for (const { field, value } of observations) {
            await expect(page.getByTestId(`reading-${field.key}`)).toHaveValue("");
            await expect(prior).toContainText(field.nativeLabel);
            await expect(prior).toContainText(field.valueKind === "text" ? value.trim() : value);
          }
          await noOverflow(page);
          await shot(page, `${tag}-4-next-visit-recall`);
        });
      }
    }
  });
}
const SENIOR = REAL.find((p) => p.profileId.endsWith("senior-3g"))!;
const PUR = "dectro-apilus:xcell-pur";
const unitsOf = (studioId: string) => sql<{ id: string; machine_profile_id: string; display_name: string; retired_at: string | null }>(
  "select id, machine_profile_id, display_name, retired_at from public.studio_machines where studio_id=$1 order by display_name", [studioId]);
async function openMachines(page: Page) {
  await page.goto("/settings/machines");
  const settings = page.getByTestId("studio-machines");
  await expect(settings).toBeVisible({ timeout: T });
  await expect(page.getByRole("main").getByText(/regist/i)).toHaveCount(0);
  await expect(page.getByRole("main").getByLabel("Default machine")).toHaveCount(1);
  return {
    settings,
    toggle: (id: string) => settings.locator("label").filter({ has: page.getByTestId(`studio-machine-switch-${id}`) }).click(),
    on: (id: string) => page.getByTestId(`studio-machine-switch-${id}`),
    choice: page.getByTestId("studio-machine-default"),
    needed: page.getByTestId("studio-machines-default-needed"),
    save: page.getByTestId("studio-machines-save"),
    saved: async () => {
      await page.getByTestId("studio-machines-save").click();
      await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
    },
  };
}
for (const device of [
  { name: "desktop 1280", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  { name: "ipad 820", viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
  { name: "mobile 390", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]) {
  test.describe(`Settings, Machines ${device.name}`, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    test("a new studio turns on its machine, picks the default, saves and charts, and never registers anything", async ({ page }) => {
      const seed = await seedE2eStudio(undefined, { chartingView: "current" });
      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
      for (const c of planContractPublication().publish) await publishMachineContractFixture(c);
      expect(await unitsOf(seed.studioId), "a new studio has no machine record").toEqual([]);
      await loginAsOwner(page, seed);
      const m = await openMachines(page);
      await shot(page, `settings-${device.viewport.width}-light`);
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await shot(page, `settings-${device.viewport.width}-dark`);
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      await m.toggle(PUR);
      await expect(m.needed).toHaveText("Turn on a machine, then choose it as the default.");
      await m.toggle(SENIOR.profileId);
      await expect(m.needed).toHaveText("Choose another default machine before saving.");
      await expect(m.save).toBeDisabled();
      await noOverflow(page);
      await shot(page, `settings-${device.viewport.width}-choose-default`);
      await m.choice.selectOption(SENIOR.profileId);
      await m.saved();
      await page.reload();
      await expect(m.choice, "the default is kept after a refresh").toHaveValue(SENIOR.profileId, { timeout: T });
      await expect(m.on(SENIOR.profileId), "the switches are kept after a refresh").toBeChecked();
      await expect(m.on(PUR)).not.toBeChecked();
      const [senior, ...more] = await unitsOf(seed.studioId);
      expect(more, "turning it on made one machine record").toEqual([]);
      await m.toggle(PUR);
      await m.choice.selectOption(PUR);
      await m.toggle(SENIOR.profileId);
      await m.saved();
      await m.toggle(SENIOR.profileId);
      await m.choice.selectOption(SENIOR.profileId);
      await m.toggle(PUR);
      await m.saved();
      expect(await unitsOf(seed.studioId), "turning it off and on again makes no second record").toEqual([senior]);
      await openCreateForm(page, clientId, sessionId);
      await openMachinePanel(page);
      await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Senior 3G", { timeout: T });
      const flash = SENIOR.modes.find((x) => x.key === "flash")!;
      await page.getByTestId("machine-mode-flash").click({ timeout: T });
      for (const { field } of modeFields(flash)) {
        const control = page.getByTestId(`reading-${field.key}`);
        if (field.valueKind === "choice") await control.selectOption(field.choices![0]!);
        else await control.fill(field.valueKind === "text" ? "003i" : (1).toFixed(field.decimals));
      }
      await noOverflow(page);
      await page.getByTestId("save-treatment-area").click({ timeout: T });
      let blockId = "";
      await expect.poll(async () => (blockId = await blockIdOf(sessionId)), { timeout: T }).not.toBe("");
      expect(await sql("select machine_profile_id, studio_machine_id, machine_mode_key from public.session_blocks where id=$1", [blockId])).toEqual([
        { machine_profile_id: SENIOR.profileId, studio_machine_id: senior!.id, machine_mode_key: "flash" },
      ]);
    });
  });
}
test.describe("Settings, Machines with two units of one model", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("both keep their record and name, and both can be chosen when charting", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { chartingView: "current" });
    const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
    for (const c of planContractPublication().publish) await publishMachineContractFixture(c);
    for (const name of ["Room 1", "Room 2"]) {
      await sql("insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,$3,$4)", [seed.studioId, SENIOR.profileId, SENIOR.version, name]);
    }
    const before = await unitsOf(seed.studioId);
    expect(before).toHaveLength(2);
    await loginAsOwner(page, seed);
    const m = await openMachines(page);
    await expect(m.on(SENIOR.profileId)).toBeChecked();
    await m.choice.selectOption(SENIOR.profileId);
    await expect(m.settings).toContainText("You have more than one of this machine, so the practitioner chooses for new treatment areas.");
    await m.saved();
    expect(await unitsOf(seed.studioId), "saving the switches changed no machine record").toEqual(before);
    await openCreateForm(page, clientId, sessionId);
    await openMachinePanel(page);
    const select = page.getByTestId("machine-select");
    await expect(select, "two of them: the practitioner chooses").toHaveValue("", { timeout: T });
    for (const u of before) {
      await select.selectOption(u.id);
      await expect(page.getByTestId("machine-chosen")).toContainText(u.display_name, { timeout: T });
    }
  });
});
