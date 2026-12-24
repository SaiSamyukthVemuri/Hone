import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const T = 20_000;
const MULTI = {
  profileId: "synthetic:demo-multineedle",
  version: 2,
  channels: 4,
  modeKey: "galvanic",
  fields: [
    { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current" },
    { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration" },
    {
      field_key: "energy_shown",
      native_unit: "device-display",
      decimals: 2,
      quantity: "energy-display",
          optional: true,
    },
  ],
} as const;
const SINGLE = {
  profileId: "synthetic:demo-single-probe",
  version: 1,
  channels: null,
  modes: {
    blend: [
      { field_key: "current", native_unit: "mA", decimals: 2, quantity: "current" },
      {
        field_key: "pulse_width",
        native_unit: "ms",
        decimals: 0,
        quantity: "duration",
        optional: true,
      },
    ],
    thermolysis: [
      { field_key: "current", native_unit: "µA", decimals: 1, quantity: "current" },
      { field_key: "intensity", native_unit: "%", decimals: 0, quantity: "intensity" },
    ],
  },
} as const;
async function noOverflow(page: Page) {
  const [sw, cw] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(
    sw,
    `no horizontal overflow (scrollWidth ${sw} vs clientWidth ${cw})`,
  ).toBeLessThanOrEqual(cw);
}
async function registerUnit(
  studioId: string,
  displayName: string,
  profileId: string,
  version: number,
  channels: number | null,
  contracts: Record<string, readonly unknown[]>,
) {
  const id = randomUUID();
  await sql(
    `insert into public.studio_machines
       (id, studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1, $2, $3, $4, $5)`,
    [id, studioId, profileId, version, displayName],
  );
  for (const [modeKey, fields] of Object.entries(contracts)) {
    await publishMachineContractFixture({
      p_machine_profile_id: profileId,
      p_machine_profile_version: version,
      p_mode_key: modeKey,
      p_channels_max: channels,
      p_requires_installed_option: null,
      p_fields: fields,
    });
  }
  return id;
}
async function capturesFor(blockId: string) {
  return sql<{
    group_key: string;
    revision: number;
    mode_key: string;
    studio_machine_id: string;
    machine_profile_id: string;
    machine_profile_version: number;
    setup_submission_id: string | null;
  }>(
    `select group_key, revision, mode_key, studio_machine_id,
            machine_profile_id, machine_profile_version, setup_submission_id
       from public.treatment_setup_captures
      where session_block_id = $1
      order by group_key, revision`,
    [blockId],
  );
}
async function readingsFor(blockId: string) {
  return sql<{
    group_key: string;
    field_key: string;
    value_numeric: string | null;
    native_unit: string;
    decimals: number;
    mode_key: string;
    observation_source: string;
  }>(
    `select group_key, field_key, value_numeric::text as value_numeric,
            native_unit, decimals, mode_key, observation_source
       from public.treatment_setup_readings
      where session_block_id = $1
      order by mode_key, group_key, field_key`,
    [blockId],
  );
}
async function readingsInStudio(studioId: string) {
  return sql<{ field_key: string; value_numeric: string | null }>(
    `select field_key, value_numeric::text as value_numeric
       from public.treatment_setup_readings where studio_id = $1`,
    [studioId],
  );
}
async function readingsOnUnit(machineId: string) {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.treatment_setup_readings
      where studio_machine_id = $1`,
    [machineId],
  );
  return Number(rows[0]!.n);
}
async function blockIdOf(sessionId: string) {
  const rows = await sql<{ id: string }>(
    `select id from public.session_blocks
      where session_id = $1 and deleted_at is null
      order by sort_order limit 1`,
    [sessionId],
  );
  return rows[0]?.id ?? "";
}
async function blockCountOf(sessionId: string) {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.session_blocks
      where session_id = $1 and deleted_at is null`,
    [sessionId],
  );
  return Number(rows[0]!.n);
}
async function openCreateForm(page: Page, clientId: string, sessionId: string) {
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
}
async function openMachinePanel(page: Page): Promise<boolean> {
  await expect(page.getByTestId("machine-first-trigger")).toBeVisible({ timeout: T });
  await page.getByTestId("machine-first-open").click();
  await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
  const select = page.getByTestId("machine-select");
  const chosen = page.getByTestId("machine-chosen");
  if ((await select.count()) === 0) return (await chosen.count()) > 0;
  return (await select.locator("option").count()) > 1 || (await chosen.count()) > 0;
}
test("a machine or mode switch discards the draft, and an out-of-service unit refuses the save @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const unitA = await registerUnit(
    seed.studioId,
    "Room 1 multineedle",
    MULTI.profileId,
    MULTI.version,
    MULTI.channels,
    { [MULTI.modeKey]: MULTI.fields },
  );
  const unitB = await registerUnit(
    seed.studioId,
    "Room 2 single-probe",
    SINGLE.profileId,
    SINGLE.version,
    SINGLE.channels,
    SINGLE.modes,
  );
  await loginAsOwner(page, seed);
  let gateOpen = false;
  await test.step("1: the create form offers both units", async () => {
    await openCreateForm(page, clientId, sessionId);
    gateOpen = await openMachinePanel(page);
    await noOverflow(page);
  });
  if (!gateOpen) {
    await test.step("GATE CLOSED: no real model is offered, and nothing is recorded", async () => {
      await expect(
        page.getByText(/No verified machine is available to select yet/i),
      ).toBeVisible({ timeout: T });
      const sel = page.getByTestId("machine-select");
      const real =
        (await sel.count()) === 0 ? 0 : (await sel.locator("option").count()) - 1;
      expect(real, "a real machine was offered with the gate closed").toBe(0);
      expect(
        await readingsInStudio(seed.studioId),
        "a reading exists although no machine could be selected",
      ).toHaveLength(0);
    });
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so the " +
        "switch cases did NOT run. Only the evidence-gating half above " +
        "executed. This run is not acceptance evidence for them.",
    });
    return;
  }
  test.info().annotations.push({
    type: "gate-open",
    description: "The unit-switch, mode-switch and out-of-service cases executed.",
  });
  expect(
    await page.getByTestId("machine-select").locator("option").count(),
    "two units plus the empty option",
  ).toBe(3);
  let blockId = "";
  await test.step("2: unit A is chosen and its OWN contract is collected", async () => {
    await page.getByTestId("machine-select").selectOption(unitA);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 1 multineedle",
      { timeout: T },
    );
    await expect(page.getByTestId("field-unit-current")).toHaveText("(µA)", {
      timeout: T,
    });
    await expect(page.getByTestId("field-unit-duration")).toHaveText("(s)");
    await expect(
      page.getByTestId("machine-mode-picker"),
      "a single-mode unit must not render a picker",
    ).toHaveCount(0, { timeout: T });
    await page.getByTestId("reading-current").fill("99");
    await page.getByTestId("reading-duration").fill("111.1");
    await page.getByTestId("reading-energy_shown").fill("9.99");
    await noOverflow(page);
  });
  await test.step("3: switching to unit B discards A's draft, unit and precision", async () => {
    await page.getByTestId("machine-select").selectOption(unitB);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 2 single-probe",
      { timeout: T },
    );
    await expect(page.getByTestId("machine-mode-picker")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("machine-mode-blend")).toBeVisible();
    await expect(page.getByTestId("machine-mode-thermolysis")).toBeVisible();
    await expect(page.getByTestId("machine-mode-blend")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("field-unit-current")).toHaveText("(mA)", {
      timeout: T,
    });
    await expect(page.getByTestId("field-label-pulse_width")).toHaveText("Pulse width");
    await expect(
      page.getByTestId("field-unit-duration"),
      "A's `duration` must be gone, not relabelled",
    ).toHaveCount(0, { timeout: T });
    await expect(
      page.getByTestId("field-label-energy_shown"),
      "A's `energy_shown` must be gone",
    ).toHaveCount(0, { timeout: T });
    await expect(
      page.getByTestId("reading-current"),
      "a draft typed under another unit survived the switch",
    ).toHaveValue("");
    await noOverflow(page);
  });
  await test.step("4: saving right now records NOTHING - not A's values, not B's", async () => {
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect
      .poll(
        async () => {
          blockId = await blockIdOf(sessionId);
          return blockId;
        },
        { timeout: T, message: "the create form saved no treatment area" },
      )
      .not.toBe("");
    expect(await capturesFor(blockId), "a capture was allocated with nothing entered")
      .toHaveLength(0);
    expect(await readingsFor(blockId)).toHaveLength(0);
    expect(
      await readingsInStudio(seed.studioId),
      "a reading was recorded although nothing was re-entered after the switch",
    ).toHaveLength(0);
  });
  await test.step("5: a MODE switch discards the draft too, and writes nothing by itself", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 2 single-probe",
      { timeout: T },
    );
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({ timeout: T });
    await page.getByTestId("reading-current").fill("1.25");
    await page.getByTestId("reading-pulse_width").fill("5");
    await page.getByTestId("machine-mode-thermolysis").click();
    await expect(page.getByTestId("machine-mode-thermolysis")).toHaveAttribute(
      "aria-pressed",
      "true",
      { timeout: T },
    );
    await expect(page.getByTestId("field-unit-current")).toHaveText("(µA)", {
      timeout: T,
    });
    await expect(page.getByTestId("field-label-intensity")).toHaveText("Intensity");
    await expect(
      page.getByTestId("reading-pulse_width"),
      "blend's `pulse_width` must be gone under thermolysis",
    ).toHaveCount(0, { timeout: T });
    await expect(
      page.getByTestId("reading-current"),
      "a draft typed under another MODE survived the switch",
    ).toHaveValue("");
    expect(await capturesFor(blockId), "a mode change recorded a capture").toHaveLength(
      0,
    );
    await page.getByTestId("reading-current").fill("4.5");
    await page.getByTestId("reading-intensity").fill("70");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
    const caps = await capturesFor(blockId);
    expect(caps, "one save, one capture").toHaveLength(1);
    expect(caps[0]!.mode_key).toBe("thermolysis");
    expect(caps[0]!.studio_machine_id).toBe(unitB);
    expect(caps[0]!.machine_profile_id).toBe(SINGLE.profileId);
    expect(caps[0]!.setup_submission_id, "a capture must carry its save").not.toBeNull();
    const rows = await readingsFor(blockId);
    expect(rows).toHaveLength(2);
    const byField = new Map(rows.map((r) => [r.field_key, r]));
    expect(byField.get("current")!.native_unit).toBe("µA");
    expect(byField.get("current")!.decimals).toBe(1);
    expect(byField.get("current")!.value_numeric).toBe("4.5");
    expect(byField.get("intensity")!.native_unit).toBe("%");
    expect(byField.get("intensity")!.value_numeric).toBe("70");
    expect(
      rows.some((r) => r.value_numeric === "1.25"),
      "the pre-switch draft was recorded under the new mode",
    ).toBe(false);
    expect(byField.has("pulse_width"), "a field of the abandoned mode was stored").toBe(
      false,
    );
  });
  await test.step("6: the SAME area then records under unit A, each capture its own", async () => {
    await page.getByTestId("machine-select").selectOption(unitA);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 1 multineedle",
      { timeout: T },
    );
    await expect(page.getByTestId("field-unit-current")).toHaveText("(µA)", {
      timeout: T,
    });
    await expect(page.getByTestId("field-label-energy_shown")).toBeVisible();
    await expect(page.getByTestId("reading-current")).toHaveValue("");
    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("reading-current").fill("115");
    await page.getByTestId("reading-duration").fill("290.0");
    await page.getByTestId("reading-energy_shown").fill("1.10");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
    const caps = await capturesFor(blockId);
    expect(caps, "the thermolysis capture plus this one").toHaveLength(2);
    const byMachine = new Map(caps.map((c) => [c.studio_machine_id, c]));
    expect(byMachine.get(unitB)!.mode_key).toBe("thermolysis");
    expect(byMachine.get(unitA)!.mode_key).toBe(MULTI.modeKey);
    expect(byMachine.get(unitA)!.machine_profile_id).toBe(MULTI.profileId);
    expect(new Set(caps.map((c) => c.setup_submission_id)).size).toBe(2);
    expect(caps.map((c) => c.revision)).toEqual([1, 1]);
    expect(
      new Set(caps.map((c) => c.studio_machine_id)).size,
      "the two captures must be on different units for this to mean anything",
    ).toBe(2);
    const rows = await readingsFor(blockId);
    expect(rows, "2 thermolysis + 3 galvanic").toHaveLength(5);
    const galv = rows.filter((r) => r.mode_key === MULTI.modeKey);
    const current = galv.find((r) => r.field_key === "current")!;
    expect(current.native_unit).toBe("µA");
    expect(current.decimals, "A's precision, not B's").toBe(0);
    expect(current.value_numeric).toBe("115");
    expect(galv.find((r) => r.field_key === "energy_shown")!.observation_source).toBe(
      "machine-displayed",
    );
    expect(
      rows.filter((r) => r.mode_key === "thermolysis").map((r) => r.value_numeric).sort(),
      "an earlier capture changed when a second unit recorded",
    ).toEqual(["4.5", "70"]);
  });
  await test.step("6b: CLEARING the machine discards the draft too - the limb this file missed", async () => {
    const cleared = await seedE2eDraftElectrolysisSession(seed);
    await openCreateForm(page, cleared.clientId, cleared.sessionId);
    expect(await openMachinePanel(page)).toBe(true);
    await page.getByTestId("machine-select").selectOption(unitA);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 1 multineedle",
      { timeout: T },
    );
    await page.getByTestId("reading-current").fill("77");
    await page.getByTestId("reading-duration").fill("210.5");
    await page.getByTestId("reading-energy_shown").fill("3.33");
    await page.getByTestId("machine-select").selectOption("");
    await expect(page.getByTestId("machine-setting-draft")).toHaveCount(0, {
      timeout: T,
    });
    await expect(page.getByTestId("machine-chosen")).toHaveCount(0);
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect
      .poll(async () => await blockCountOf(cleared.sessionId), {
        timeout: T,
        message: "the create form saved no treatment area",
      })
      .toBe(1);
    const clearedBlock = await blockIdOf(cleared.sessionId);
    expect(
      await capturesFor(clearedBlock),
      "the draft survived the clear and was recorded under the un-chosen unit",
    ).toHaveLength(0);
    expect(await readingsFor(clearedBlock)).toHaveLength(0);
    const anywhere = await sql<{ n: string }>(
      `select count(*)::text as n from public.treatment_setup_readings
        where studio_id = $1 and value_numeric = 77`,
      [seed.studioId],
    );
    expect(Number(anywhere[0]!.n), "the cleared draft reached the record").toBe(0);
  });
  await test.step("7: a unit taken OUT OF SERVICE mid-draft refuses the save, and no area is created", async () => {
    const second = await seedE2eDraftElectrolysisSession(seed);
    await openCreateForm(page, second.clientId, second.sessionId);
    expect(await openMachinePanel(page)).toBe(true);
    await page.getByTestId("machine-select").selectOption(unitA);
    await expect(page.getByTestId("machine-chosen")).toContainText(
      "Room 1 multineedle",
      { timeout: T },
    );
    await page.getByTestId("reading-current").fill("130");
    await page.getByTestId("reading-duration").fill("240.0");
    await page.getByTestId("reading-energy_shown").fill("2.00");
    await sql(`update public.studio_machines set retired_at = now() where id = $1`, [
      unitA,
    ]);
    expect(
      await blockCountOf(second.sessionId),
      "the new session starts with no area",
    ).toBe(0);
    const beforeOnUnitA = await readingsOnUnit(unitA);
    const beforeInStudio = (await readingsInStudio(seed.studioId)).length;
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(
      page.getByRole("alert").filter({ hasText: /not registered to this studio/i }),
    ).toBeVisible({ timeout: T });
    expect(
      await blockCountOf(second.sessionId),
      "a refused save left a treatment area behind",
    ).toBe(0);
    expect(
      await readingsOnUnit(unitA),
      "the refused save recorded against the retired unit",
    ).toBe(beforeOnUnitA);
    expect(
      (await readingsInStudio(seed.studioId)).length,
      "the refused save recorded somewhere in the studio",
    ).toBe(beforeInStudio);
    await noOverflow(page);
  });
});
