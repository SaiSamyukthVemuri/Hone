import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { MACHINE_CATALOGUE } from "../lib/machines/catalogue";
import { modeFields } from "../lib/machines/profile-contract";
import { planContractPublication } from "../lib/machines/contract-publication";
import { LEGACY_MACHINE_OPTION_VALUE } from "../lib/machines/legacy-machine";

// HON-81 (Sam, Senior 3G for the new studio). The owner's machine switches, end to end on an EMULATED iPad:
//   1. the owner switches Apilus Senior 3G on in Settings (the database creates the studio's Senior unit from the published contract);
//   2. makes it the studio default;
//   3. in a new treatment area the default opens at once, and switching to the xCell and back changes the fields;
//   4. Senior readings are saved, and reopen intact after a reload;
//   5. the owner moves the default back to XCell Pur and switches Senior off: the saved Senior area still reads, and a new area no longer offers Senior.
// iPad WebKit EMULATION (Playwright's WebKit with the iPad gen 7 profile). This is NOT real Safari and NOT a real device. Runs only in the
// non-required `webkit-ipad-multiplex` project (HONE_E2E_WEBKIT=1) and skips everywhere else. Synthetic studio, client and values; local stack only.
const T = 30_000;
const SEN = "dectro-apilus:senior-3g";
const SENIOR = MACHINE_CATALOGUE.find((p) => p.profileId === SEN && p.version === 3)!;
const FLASH = SENIOR.modes.find((m) => m.key === "flash")!;

test.beforeEach(({}, info: TestInfo) => { test.skip(info.project.name !== "webkit-ipad-multiplex", "runs in the webkit-ipad-multiplex project"); });

async function openNewArea(page: Page, clientId: string, sessionId: string) {
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByTestId("machine-first-panel"), "the switches apply: a new area opens its machine without a click").toBeVisible({ timeout: T });
}
const toggle = (page: Page, modelId: string) => page.locator("label").filter({ has: page.getByTestId(`studio-machine-switch-${modelId}`) });
const message = (page: Page) => page.getByTestId("studio-machines-message");

test("owner enables Senior 3G, makes it the default, charts and reopens it, then switches it off with the treatment still readable", async ({ page }) => {
  test.setTimeout(300_000);
  expect(SENIOR?.availability, "the Senior 3G v3 profile is active").toBe("active");
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  // The published contracts, as the operator tool writes them (idempotent), and the switches' rollout for THIS studio only.
  for (const c of planContractPublication().publish) {
    await sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [c.p_machine_profile_id, c.p_machine_profile_version, c.p_mode_key, c.p_channels_max, c.p_requires_installed_option, JSON.stringify(c.p_fields)]);
  }
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);
  expect(await sql(`select model_id, enabled from public.studio_machine_models where studio_id=$1 order by model_id`, [seed.studioId])).toEqual([
    { model_id: "dectro-apilus:junior-3g", enabled: false }, { model_id: "dectro-apilus:senior-3g", enabled: false },
    { model_id: "dectro-apilus:xcell-pro", enabled: false }, { model_id: "dectro-apilus:xcell-pur", enabled: true },
  ]);

  await loginAsOwner(page, seed);

  // 1. Enable Senior 3G.
  await page.goto("/settings/machines");
  await expect(page.getByTestId("studio-machines")).toBeVisible({ timeout: T });
  await expect(page.getByTestId("studio-machines")).toContainText("Dectro");
  await toggle(page, SEN).click();
  await expect(message(page)).toHaveText("Apilus Senior 3G turned on.", { timeout: T });
  await expect(page.getByTestId(`studio-machine-switch-${SEN}`)).toBeChecked();
  const units = await sql<{ id: string; display_name: string; machine_profile_version: number }>(
    `select id, display_name, machine_profile_version from public.studio_machines where studio_id=$1 and machine_profile_id=$2 and retired_at is null and not is_unspecified`, [seed.studioId, SEN]);
  expect(units, "switching Senior on gave the studio one unit on the published v3 contract").toEqual([{ id: expect.any(String), display_name: "Apilus Senior 3G", machine_profile_version: 3 }]);
  const seniorUnit = units[0]!.id;

  // 2. Make it the default.
  await page.getByTestId("studio-machine-default").selectOption(SEN);
  await expect(message(page)).toHaveText("Default machine saved.", { timeout: T });
  expect((await sql(`select model_id from public.studio_machine_default where studio_id=$1`, [seed.studioId]))[0]).toEqual({ model_id: SEN });
  await expect(page.getByTestId(`studio-machine-switch-${SEN}`), "the default cannot be switched off").toBeDisabled();

  // 3. A new area opens on the default; switching machines changes the fields.
  await openNewArea(page, clientId, sessionId);
  await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Senior 3G", { timeout: T });
  await expect(page.getByTestId(`machine-mode-${FLASH.key}`)).toBeVisible({ timeout: T });
  const options = await page.getByTestId("machine-select").locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  expect(options, "both enabled machines are listed").toEqual(expect.arrayContaining([seniorUnit, LEGACY_MACHINE_OPTION_VALUE]));
  await page.getByTestId("machine-select").selectOption(LEGACY_MACHINE_OPTION_VALUE);
  await expect(page.getByTestId(`machine-mode-${FLASH.key}`), "the xCell has no Senior modes").toHaveCount(0, { timeout: T });
  await expect(page.getByRole("button", { name: "Thermolysis", exact: true }).first(), "the xCell's own modes").toBeVisible({ timeout: T });
  await page.screenshot({ path: test.info().outputPath("3a-xcell-fields.png"), fullPage: true });
  await page.getByTestId("machine-select").selectOption(seniorUnit);
  await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Senior 3G", { timeout: T });
  await page.getByTestId(`machine-mode-${FLASH.key}`).click({ timeout: T });

  // 4. Record Senior readings, save, reload, reopen.
  const observations = modeFields(FLASH).map(({ field, stageKey }, index) => ({
    stageKey, field,
    value: field.valueKind === "choice" ? field.choices![0]! : field.valueKind === "text" ? "003i" : (index + 1 + 27 / 10 ** field.decimals).toFixed(field.decimals),
  }));
  for (const { field, value } of observations) {
    await expect(page.getByTestId(`field-label-${field.key}`)).toHaveText(field.nativeLabel);
    const control = page.getByTestId(`reading-${field.key}`);
    if (field.valueKind === "choice") await control.selectOption(value); else await control.fill(value);
  }
  await page.screenshot({ path: test.info().outputPath("3b-senior-fields.png"), fullPage: true });
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  let blockId = "";
  await expect.poll(async () => (blockId = (await sql<{ id: string }>(`select id from public.session_blocks where session_id=$1 and deleted_at is null`, [sessionId]))[0]?.id ?? ""), { timeout: T }).not.toBe("");
  const stored = () => sql<{ field_key: string; value_numeric: string | null; value_text: string | null; machine_profile_id: string }>(
    `select field_key, value_numeric::text as value_numeric, value_text, machine_profile_id from public.treatment_setup_readings where session_block_id=$1`, [blockId]);
  await expect.poll(async () => (await stored()).length, { timeout: T }).toBe(observations.length);
  expect((await stored()).every((r) => r.machine_profile_id === SEN), "saved as the Senior 3G model").toBe(true);
  expect((await sql(`select machine_profile_id, studio_machine_id, machine_mode_key from public.session_blocks where id=$1`, [blockId]))[0]).toEqual({ machine_profile_id: SEN, studio_machine_id: seniorUnit, machine_mode_key: FLASH.key });
  const readsBack = async (stage: string) => {
    await page.reload();
    const card = page.getByTestId(`area-section-${blockId}`);
    await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
    for (const { field, value } of observations) await expect(card, `${stage}: ${field.key}`).toContainText(field.valueKind === "text" ? value.trim() : value);
    await page.screenshot({ path: test.info().outputPath(`${stage}.png`), fullPage: true });
  };
  await readsBack("4-reopened-senior");

  // 5. Move the default back to XCell Pur, switch Senior off; the saved treatment still reads, and a new area no longer offers Senior.
  await page.goto("/settings/machines");
  await page.getByTestId("studio-machine-default").selectOption("dectro-apilus:xcell-pur");
  await expect(message(page)).toHaveText("Default machine saved.", { timeout: T });
  await toggle(page, SEN).click();
  await expect(message(page)).toHaveText("Apilus Senior 3G turned off.", { timeout: T });
  expect((await sql(`select enabled from public.studio_machine_models where studio_id=$1 and model_id=$2`, [seed.studioId, SEN]))[0]).toEqual({ enabled: false });
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await readsBack("5-senior-off-still-readable");
  expect(await stored(), "nothing about the saved readings changed").toHaveLength(observations.length);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
  const after = await page.getByTestId("machine-select").locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  expect(after, "a new area no longer offers the switched-off Senior").not.toContain(seniorUnit);
});
