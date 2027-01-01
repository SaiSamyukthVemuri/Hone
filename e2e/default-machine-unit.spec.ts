import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { MACHINE_CATALOGUE } from "../lib/machines/catalogue";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";

const T = 30_000;
const SEN = "dectro-apilus:senior-3g";
const SENIOR = MACHINE_CATALOGUE.find((p) => p.profileId === SEN && p.availability === "active")!;
const XCELL = "dectro-apilus:xcell-pur";
const WIDTHS = [1440, 810, 390] as const;

async function openMachine(page: Page) {
  await expect(page.getByTestId("machine-first-panel"), "with the switches on a new area opens its machine by itself").toBeVisible({ timeout: T });
}

async function shots(page: Page, name: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("Settings has one default machine: one Senior opens for a new area, a pick does not follow to the next visit, and with two Seniors the practitioner chooses (HON-129)", async ({ page }) => {
  test.setTimeout(300_000);
  const seed = await seedE2eStudio();
  const first = await seedE2eDraftElectrolysisSession(seed);
  for (const c of planContractPublication().publish.filter((c) => c.p_machine_profile_id === SEN)) await publishMachineContractFixture(c);
  const addUnit = async (name: string) => (await sql<{ id: string }>(
    `insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1, $2, $3, $4) returning id`,
    [seed.studioId, SEN, SENIOR.version, name],
  ))[0]!.id;
  const room1 = await addUnit("Room 1 Senior");
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);

  await loginAsOwner(page, seed);
  await page.goto("/settings/machines");
  await expect(page.getByTestId("studio-machines")).toBeVisible({ timeout: T });
  await expect(page.getByRole("main").getByRole("combobox"), "one default machine control").toHaveCount(1);
  await expect(page.getByRole("main")).not.toContainText(/regist|Room 1 Senior/i);
  await expect(page.getByTestId(`studio-machine-switch-${SEN}`), "the studio already has one, so it is on").toBeChecked();
  await page.getByTestId("studio-machine-default").selectOption(SEN);
  await page.getByTestId("studio-machines-save").click();
  await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
  await shots(page, "1-settings-one-default");

  await page.goto(`/clients/${first.clientId}/sessions/${first.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "the only Senior, the default model").toHaveValue(room1, { timeout: T });
  await shots(page, "2-new-area-opens-on-default");
  await page.getByTestId("machine-select").selectOption("legacy:xcell");
  await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });

  const next = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${next.clientId}/sessions/${next.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "a pick in one visit does not follow to the next").toHaveValue(room1, { timeout: T });

  await addUnit("Room 2 Senior");
  const third = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${third.clientId}/sessions/${third.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "two of the default model: the practitioner chooses").toHaveValue("", { timeout: T });
});

test("an area saved with the default machine switches to MultiPlex, back, again, after a reload and Restore, and from a copied visit (HON-8)", async ({ page }) => {
  test.setTimeout(300_000);
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  for (const c of planContractPublication().publish.filter((c) => c.p_machine_profile_id === XCELL)) await publishMachineContractFixture(c);
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);
  const areasOf = (session: string) => sql<{ id: string; live: boolean; machine_profile_id: string | null; studio_machine_id: string | null; machine_mode_key: string | null; apilus_modality: string | null }>(
    `select id, deleted_at is null as live, machine_profile_id, studio_machine_id, machine_mode_key, apilus_modality from public.session_blocks where session_id = $1 order by sort_order, created_at`, [session]);
  const modality = page.getByTestId("modality-select");
  const notes = page.getByTestId("additional-notes");
  const intensity = page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first();
  const readings = { displayed_el: "12", slow_thermolysis_duration: "1.85", slow_thermolysis_intensity: "30", snap_duration: "0.033", snap_intensity: "60", snap_count: "3" };
  const fill = async () => { for (const [key, value] of Object.entries(readings)) await page.getByTestId(`reading-${key}`).fill(value); };
  const saveLabelledArea = async (session: string) => {
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(async () => (await areasOf(session)).length, { timeout: T }).toBe(1);
    const [area] = await areasOf(session);
    expect(area, "the form saved the default machine's name and no unit").toMatchObject({ live: true, machine_profile_id: "dectro-apilus:xcell", studio_machine_id: null, machine_mode_key: null, apilus_modality: "Picoflash" });
    return area!.id;
  };
  const expectOneMultiplex = async (session: string, earlierId: string) => {
    await expect.poll(async () => (await areasOf(session)).filter((a) => a.live).map((a) => a.machine_mode_key), { timeout: T, message: "one live area, and it is MultiPlex" }).toEqual(["multiplex"]);
    const all = await areasOf(session);
    const made = all.find((a) => a.live)!;
    expect(made).toMatchObject({ machine_profile_id: XCELL, apilus_modality: null });
    expect(made.studio_machine_id).not.toBeNull();
    expect(all.find((a) => a.id === earlierId), "the earlier area is kept as history, without a changed modality").toMatchObject({ live: false, machine_profile_id: "dectro-apilus:xcell", apilus_modality: "Picoflash" });
    const saved = await sql<{ field_key: string; value: string }>(`select field_key, value_numeric::text as value from public.treatment_setup_readings where session_block_id = $1`, [made.id]);
    expect(Object.fromEntries(saved.map((r) => [r.field_key, r.value]))).toMatchObject(readings);
    return made.id;
  };

  await loginAsOwner(page, seed);
  await page.goto("/settings/machines");
  const defaultMachine = page.getByTestId("studio-machine-default");
  await expect(defaultMachine).toBeVisible({ timeout: T });
  if ((await defaultMachine.inputValue()) !== XCELL) {
    await defaultMachine.selectOption(XCELL);
    await page.getByTestId("studio-machines-save").click();
    await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
  }

  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await openMachine(page);
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await page.getByTestId("laterality-Chin-left").click();
  await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Thermolysis", exact: true }).click();
  await modality.selectOption("Picoflash");
  await intensity.fill("40");
  const first = await saveLabelledArea(sessionId);

  await page.getByTestId(`edit-area-${first}`).click({ timeout: T });
  await notes.fill("Synthetic note, kept");
  await modality.selectOption("Multiplex");
  await expect(page.getByTestId("reading-displayed_el"), "MultiPlex shows its own reading fields").toBeVisible({ timeout: T });
  await expect(intensity, "and no Thermolysis fields").toHaveCount(0);
  await page.getByTestId("reading-displayed_el").fill("12");
  await modality.selectOption("Picoflash");
  await expect(page.getByTestId("machine-setting-draft")).toHaveCount(0);
  await expect(intensity).toHaveValue("40");
  await expect(notes).toHaveValue("Synthetic note, kept");
  await modality.selectOption("Multiplex");
  await expect(page.getByTestId("reading-displayed_el")).toHaveValue("12", { timeout: T });
  await fill();
  await expect.poll(() => page.evaluate(() => JSON.stringify({ ...window.sessionStorage })), { timeout: T }).toContain("0.033");
  expect((await areasOf(sessionId)).map((a) => [a.id, a.live, a.apilus_modality]), "nothing is written before Save").toEqual([[first, true, "Picoflash"]]);

  page.once("dialog", (d) => void d.accept());
  await page.reload();
  await expect(page.getByTestId("kept-block-draft")).toBeVisible({ timeout: T });
  await modality.selectOption("Multiplex");
  await expect(page.getByTestId("reading-displayed_el")).toBeVisible({ timeout: T });
  await page.getByTestId("kept-block-draft-restore").click();
  await expect(notes).toHaveValue("Synthetic note, kept");
  for (const [key, value] of Object.entries(readings)) await expect(page.getByTestId(`reading-${key}`)).toHaveValue(value);
  await page.getByTestId("save-treatment-area").click();
  const made = await expectOneMultiplex(sessionId, first);

  await page.reload();
  const card = page.getByTestId(`area-section-${made}`);
  await expect(card).toContainText("1.85", { timeout: T });
  await expect(card).toContainText("Synthetic note, kept");
  await expect(page.getByTestId(`area-section-${first}`)).toHaveCount(0);
  await page.getByTestId(`edit-area-${made}`).click();
  await expect(modality).toHaveValue("Multiplex", { timeout: T });

  const [{ id: practitionerId }] = await sql<{ id: string }>(`select practitioner_id as id from public.sessions where id = $1`, [sessionId]);
  const [{ id: earlier }] = await sql<{ id: string }>(`insert into public.clients (studio_id, name) values ($1, 'Synthetic copied client') returning id`, [seed.studioId]);
  const visit = async (startedAt: string) => (await sql<{ id: string }>(`insert into public.sessions (studio_id, client_id, practitioner_id, modality, started_at) values ($1, $2, $3, 'electrolysis', now() - $4::interval) returning id`, [seed.studioId, earlier, practitionerId, startedAt]))[0]!.id;
  const lastVisit = await visit("20 days");
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality, machine_profile_id) values (gen_random_uuid(), $1, $2, 1, 'Chin', 'left', 'thermo', 'Picoflash', 'dectro-apilus:xcell')`, [seed.studioId, lastVisit]);
  await sql(`insert into public.electrolysis_entries (session_id, block_id, area, areas, mode, thermolysis_intensity_percent) select $1, id, 'Chin', array['Chin']::text[], 'thermo', 40 from public.session_blocks where session_id = $1`, [lastVisit]);
  const today = await visit("1 minute");
  await page.goto(`/clients/${earlier}/sessions/${today}`);
  await page.getByTestId("copy-last-visit").click({ timeout: T });
  await expect(modality).toHaveValue("Picoflash", { timeout: T });
  await expect(intensity).toHaveValue("40");
  const side = page.getByTestId("laterality-Chin-left");
  if (!(await side.isVisible())) await page.getByRole("button", { name: "Chin", exact: true }).click();
  await side.click();
  const copied = await saveLabelledArea(today);
  await page.getByTestId(`edit-area-${copied}`).click({ timeout: T });
  await modality.selectOption("Multiplex");
  await expect(page.getByTestId("reading-displayed_el")).toBeVisible({ timeout: T });
  await fill();
  await page.getByTestId("save-treatment-area").click();
  await expectOneMultiplex(today, copied);
});
