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
// A second test (Sam, 5 Dec, Junior 3G): the two new Junior modes appear only once their contracts publish; Junior and Senior switch in one
// area; Junior Thermolysis 0.1 and 0.12 and Junior OmniBlend save and reopen; an older Junior chart still opens; no citation reaches the chart.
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
const JUN = "dectro-apilus:junior-3g";
const NEW_JUNIOR = ["thermolysis", "omniblend"];
const isNewJunior = (c: { p_machine_profile_id: string; p_mode_key: string }) => c.p_machine_profile_id === JUN && NEW_JUNIOR.includes(c.p_mode_key);
const toggle = (page: Page, modelId: string) => page.locator("label").filter({ has: page.getByTestId(`studio-machine-switch-${modelId}`) });
const message = (page: Page) => page.getByTestId("studio-machines-message");

test("owner enables Senior 3G, makes it the default, charts and reopens it, then switches it off with the treatment still readable", async ({ page }) => {
  test.setTimeout(300_000);
  expect(SENIOR?.availability, "the Senior 3G v3 profile is active").toBe("active");
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  // The published contracts, as the operator tool writes them (idempotent), and the switches' rollout for THIS studio only.
  // Everything production publishes today; the two new Junior rows stay unpublished here so the Junior test below can show them arrive.
  for (const c of planContractPublication().publish.filter((c) => !isNewJunior(c))) {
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

// Sam's chart (5 Dec): machine picker, modes and reading fields only. None of the profile's documentation reaches the chart.
const CITATION = /Pending studio confirmation|Profile version|Confirmed against this studio|Manufacturer manual|Operating instructions|specification p\d|Screen p\d|\bp\d{2}\b/;
const JUNIOR = MACHINE_CATALOGUE.find((p) => p.profileId === JUN && p.version === 3)!;

test("Junior 3G: the new modes appear only once published, Junior and Senior switch, Thermolysis 0.1 and 0.12 and OmniBlend save and reopen, an older Junior chart still opens", async ({ page }) => {
  test.setTimeout(480_000);
  expect(JUNIOR?.availability, "the Junior 3G v3 profile is active").toBe("active");
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const sync = (c: ReturnType<typeof planContractPublication>["publish"][number]) =>
    sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [c.p_machine_profile_id, c.p_machine_profile_version, c.p_mode_key, c.p_channels_max, c.p_requires_installed_option, JSON.stringify(c.p_fields)]);
  const plan = planContractPublication().publish;
  for (const c of plan.filter((c) => !isNewJunior(c))) await sync(c);
  // Contracts are global and never unpublished: if another spec on this stack already published the two rows, the BEFORE half cannot be shown.
  const published = await sql<{ n: string }>(`select count(*)::text as n from public.machine_profile_mode_contract where machine_profile_id=$1 and machine_profile_version=3 and mode_key = any($2)`, [JUN, NEW_JUNIOR]);
  const beforeShown = published[0]!.n === "0";
  if (!beforeShown) test.info().annotations.push({ type: "note", description: "the two new Junior rows were already published on this stack; the before-publication half was not shown" });
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);
  await loginAsOwner(page, seed);

  // Settings: switch Senior and Junior on; Junior becomes the default.
  await page.goto("/settings/machines");
  await expect(page.getByTestId("studio-machines")).toBeVisible({ timeout: T });
  await toggle(page, SEN).click();
  await expect(message(page)).toHaveText("Apilus Senior 3G turned on.", { timeout: T });
  await toggle(page, JUN).click();
  await expect(message(page)).toHaveText("Apilus Junior 3G turned on.", { timeout: T });
  await page.getByTestId("studio-machine-default").selectOption(JUN);
  await expect(message(page)).toHaveText("Default machine saved.", { timeout: T });
  const unitOf = async (model: string) => (await sql<{ id: string }>(`select id from public.studio_machines where studio_id=$1 and machine_profile_id=$2 and retired_at is null and not is_unspecified`, [seed.studioId, model]))[0]!.id;
  const juniorUnit = await unitOf(JUN);
  const seniorUnit = await unitOf(SEN);

  const blocks = () => sql<{ id: string; machine_mode_key: string | null }>(`select id, machine_mode_key from public.session_blocks where session_id=$1 and deleted_at is null`, [sessionId]);
  const modeButtons = async () => page.locator('[data-testid^="machine-mode-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("machine-mode-", "")).filter((k) => k !== "picker" && k !== "unresolved"));
  const panelHasNoCitation = async (where: string) => expect(await page.getByTestId("machine-first-panel").innerText(), `${where}: no citation, profile version or confirmation on the chart`).not.toMatch(CITATION);
  // Fill every field of the mode, save, and return the new area's id with what was typed.
  const saveArea = async (modeKey: string, values: Record<string, string>, shot: string) => {
    const known = new Set((await blocks()).map((b) => b.id));
    const m = JUNIOR.modes.find((x) => x.key === modeKey)!;
    await page.getByTestId(`machine-mode-${modeKey}`).click({ timeout: T });
    const typed = modeFields(m).map(({ field }, index) => ({
      field, value: values[field.key] ?? (field.valueKind === "text" ? "003i" : (index + 1 + 27 / 10 ** field.decimals).toFixed(field.decimals)),
    }));
    for (const { field, value } of typed) await page.getByTestId(`reading-${field.key}`).fill(value);
    await panelHasNoCitation(`Junior ${modeKey}`);
    await page.screenshot({ path: test.info().outputPath(`${shot}.png`), fullPage: true });
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    let id = "";
    await expect.poll(async () => (id = (await blocks()).find((b) => !known.has(b.id))?.id ?? ""), { timeout: T }).not.toBe("");
    await expect.poll(async () => (await sql(`select 1 from public.treatment_setup_readings where session_block_id=$1`, [id])).length, { timeout: T }).toBe(typed.length);
    return { id, typed };
  };

  // 1. An OLDER Junior chart, saved under today's publication: Flash Thermo. Before the two rows publish, Junior offers only its three modes.
  await openNewArea(page, clientId, sessionId);
  await expect(page.getByTestId("machine-chosen"), "the Junior default opens at once").toContainText("Apilus Junior 3G", { timeout: T });
  await expect(page.getByTestId("machine-mode-flash")).toHaveText(/Flash Thermo/, { timeout: T });
  if (beforeShown) expect(await modeButtons(), "before publication: no Thermolysis or OmniBlend").toEqual(["flash", "blend", "electrolysis"]);
  const older = await saveArea("flash", {}, "6a-junior-flash-before-publication");

  // 2. Publish the two Junior rows, as the operator tool would; the modes now appear.
  for (const c of plan.filter(isNewJunior)) await sync(c);
  await openNewArea(page, clientId, sessionId);
  await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Junior 3G", { timeout: T });
  await expect.poll(modeButtons, { timeout: T }).toEqual(["thermolysis", "flash", "blend", "omniblend", "electrolysis"]);
  await expect(page.getByTestId("machine-mode-thermolysis"), "Thermolysis and Flash Thermo are separate modes").toHaveText(/^Thermolysis/);
  const options = await page.getByTestId("machine-select").locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  expect(options, "the picker lists every enabled machine").toEqual(expect.arrayContaining([juniorUnit, seniorUnit, LEGACY_MACHINE_OPTION_VALUE]));
  // Switch to Senior and back: the fields follow the machine.
  await page.getByTestId("machine-select").selectOption(seniorUnit);
  await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Senior 3G", { timeout: T });
  await expect(page.getByTestId("machine-mode-microflash"), "Senior's own modes").toBeVisible({ timeout: T });
  await expect(page.getByTestId("machine-mode-thermolysis"), "Senior has no Junior Thermolysis").toHaveCount(0);
  await panelHasNoCitation("Senior");
  await page.getByTestId("machine-select").selectOption(juniorUnit);
  await expect(page.getByTestId("machine-chosen")).toContainText("Apilus Junior 3G", { timeout: T });
  const tenths = await saveArea("thermolysis", { hf_pulse_time: "0.1" }, "6b-junior-thermolysis-0.1");
  await openNewArea(page, clientId, sessionId);
  const hundredths = await saveArea("thermolysis", { hf_pulse_time: "0.12" }, "6c-junior-thermolysis-0.12");
  await openNewArea(page, clientId, sessionId);
  await page.getByTestId("machine-mode-omniblend").click({ timeout: T });
  await expect(page.getByTestId("reading-starting_current"), "OmniBlend has no starting-current field").toHaveCount(0);
  const omni = await saveArea("omniblend", {}, "6d-junior-omniblend");

  // 3. What the database kept: the exact digits, the right modes, the Junior model.
  const stored = async (blockId: string) => sql<{ field_key: string; value_numeric: string | null; value_text: string | null; machine_profile_id: string; mode_key: string }>(
    `select field_key, value_numeric::text as value_numeric, value_text, machine_profile_id, mode_key from public.treatment_setup_readings where session_block_id=$1`, [blockId]);
  expect((await stored(tenths.id)).find((r) => r.field_key === "hf_pulse_time")).toMatchObject({ value_numeric: "0.1", mode_key: "thermolysis", machine_profile_id: JUN });
  expect((await stored(hundredths.id)).find((r) => r.field_key === "hf_pulse_time")).toMatchObject({ value_numeric: "0.12", mode_key: "thermolysis", machine_profile_id: JUN });
  expect((await stored(omni.id)).map((r) => r.field_key).sort()).toEqual(["galvanic_current", "galvanic_time", "max_hf", "program_identifier"]);
  expect((await stored(older.id)).every((r) => r.mode_key === "flash")).toBe(true);
  expect(Object.fromEntries((await blocks()).map((b) => [b.id, b.machine_mode_key]))).toMatchObject({ [older.id]: "flash", [tenths.id]: "thermolysis", [hundredths.id]: "thermolysis", [omni.id]: "omniblend" });

  // 4. Reopen after a reload: every area reads back; 0.1 shows padded to the two places the contract displays ("0.10"), never rounded.
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  const reads = async (area: { id: string; typed: Array<{ field: { key: string }; value: string }> }, shown: Record<string, string> = {}) => {
    const card = page.getByTestId(`area-section-${area.id}`);
    await expect(card.getByTestId("machine-recorded-setups")).toBeVisible({ timeout: T });
    for (const { field, value } of area.typed) await expect(card, field.key).toContainText(shown[field.key] ?? value);
  };
  await reads(older);
  await reads(tenths, { hf_pulse_time: "0.10" });
  await reads(hundredths);
  await reads(omni);
  expect(await page.locator("main").innerText(), "the reopened chart carries no citation, profile version or confirmation").not.toMatch(CITATION);
  await page.screenshot({ path: test.info().outputPath("7-reopened-junior.png"), fullPage: true });
});
