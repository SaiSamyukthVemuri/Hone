import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const T = 20_000;

const SYNTHETIC_PROFILE_ID = "synthetic:demo-multineedle";
const SYNTHETIC_VERSION = 2;
const SYNTHETIC_CHANNELS = 4;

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

async function registerMachine(studioId: string, displayName: string) {
  const id = randomUUID();
  await sql(
    `insert into public.studio_machines
       (id, studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1, $2, $3, $4, $5)`,
    [id, studioId, SYNTHETIC_PROFILE_ID, SYNTHETIC_VERSION, displayName],
  );

  await sql(
    `select public.sync_machine_profile_contract($1, $2, 'galvanic', $3, null, $4::jsonb)`,
    [
      SYNTHETIC_PROFILE_ID,
      SYNTHETIC_VERSION,
      SYNTHETIC_CHANNELS,
      JSON.stringify([
        { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current" },
        { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration" },
        {
          field_key: "energy_shown",
          native_unit: "device-display",
          decimals: 2,
          quantity: "energy-display",
          optional: true,
        },
      ]),
    ],
  );
  return id;
}

async function readingsFor({ blockId }: { blockId: string }) {
  return sql<{
    field_key: string;
    value_numeric: string | null;
    native_unit: string;
    decimals: number;
    machine_profile_id: string;
    machine_profile_version: number;
    observation_source: string;
    group_key: string;
    channels: number[];
    recorded_by_practitioner_id: string | null;
  }>(
    `select field_key, value_numeric::text as value_numeric, native_unit, decimals,
            machine_profile_id, machine_profile_version, observation_source,
            group_key, channels, recorded_by_practitioner_id
       from public.treatment_setup_readings
      where session_block_id = $1
      order by group_key, field_key`,
    [blockId],
  );
}

async function readingsInStudio(studioId: string) {
  return sql<{ field_key: string; session_block_id: string }>(
    `select field_key, session_block_id
       from public.treatment_setup_readings
      where studio_id = $1
      order by field_key`,
    [studioId],
  );
}

async function seedNextVisitForSameClient(
  studioId: string,
  clientId: string,
): Promise<{ sessionId: string }> {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners
        where studio_id = $1 and role = 'owner' limit 1`,
      [studioId],
    )
  )[0]!;
  const rows = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, client_id, practitioner_id, modality)
     values ($1, $2, $3, 'electrolysis')
     returning id`,
    [studioId, clientId, prac.id],
  );
  return { sessionId: rows[0]!.id };
}

async function openSettingsForm(page: Page, clientId: string, sessionId: string) {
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
  const options = await select.locator("option").count();
  return options > 1 || (await chosen.count()) > 0;
}

test("machine-first: no real model is ever offered, and the synthetic workflow records and retrieves @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  let gateOpen = false;

  await test.step("1: the panel makes no request until asked, then opens", async () => {
    await openSettingsForm(page, clientId, sessionId);
    gateOpen = await openMachinePanel(page);
    await noOverflow(page);
  });

  await test.step("2: no REAL model is offered, and no procurement wall is shown", async () => {
    const optionText = (
      await page.getByTestId("machine-select").locator("option").allTextContents()
    ).join(" | ");

    for (const real of ["Silhouet-Tone", "Permanence", "Dectro", "Apilus"]) {
      expect(
        optionText,
        `${real} was OFFERED as selectable while its evidence is incomplete`,
      ).not.toContain(real);
    }

    const panel = await page.getByTestId("machine-first-panel").innerText();
    for (const gone of [
      "Not yet selectable",
      "Silhouet-Tone",
      "Permanence",
      "Dectro",
      "firmware",
      "operating-screen",
    ]) {
      expect(
        panel,
        `${gone} is procurement detail; it does not belong on a charting form`,
      ).not.toContain(gone);
    }
  });

  if (!gateOpen) {
    await test.step("GATE CLOSED: nothing is selectable, which is the rule under test", async () => {
      await expect(
        page.getByText(/No verified machine is available to select yet/i),
      ).toBeVisible({ timeout: T });
      const sel = page.getByTestId("machine-select");
      const real =
        (await sel.count()) === 0
          ? 0
          : (await sel.locator("option").count()) - 1;
      expect(real, "no real machine may be offered with the gate closed").toBe(0);
      const rows = await readingsInStudio(seed.studioId);
      expect(rows, "a reading was recorded while no profile was selectable").toHaveLength(0);
    });
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so the " +
        "selection/save/retrieval half did not run. Set it in E2E_WEB_SERVER_ENV " +
        "to exercise the full workflow. The evidence-gating half above DID run.",
    });
    return;
  }

  let blockId = "";

  await test.step("3: the synthetic machine is selectable, and names its model", async () => {
    await expect(page.getByTestId("machine-select")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("machine-select")).toContainText(
      "Synthetic Demo Multineedle",
    );
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await noOverflow(page);
  });

  await test.step("4: the chart shows that model's NATIVE fields", async () => {
    await expect(page.getByTestId("field-label-current")).toHaveText("Current", {
      timeout: T,
    });
    await expect(page.getByTestId("field-unit-current")).toHaveText("(µA)");
    await expect(page.getByTestId("field-label-duration")).toHaveText("Time");
    await expect(page.getByTestId("field-unit-duration")).toHaveText("(s)");
  });

  await test.step("5: save the settings block, so there is a block to record against", async () => {
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(
        async () => {
          const rows = await sql<{ id: string }>(
            `select id from public.session_blocks
              where session_id = $1 and deleted_at is null order by sort_order limit 1`,
            [sessionId],
          );
          blockId = rows[0]?.id ?? "";
          return blockId;
        },
        { timeout: T, message: "the settings block never saved" },
      )
      .not.toBe("");
  });

  await test.step("6: READINGS SAVE to the database, with native unit and precision", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    const open = await openMachinePanel(page);
    expect(open, "the machine panel did not offer a selection on the edit form").toBe(
      true,
    );

    await page.getByTestId("machine-select").selectOption(machineId);

    await page.getByTestId("reading-current").fill("135");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("12.25");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });

    const rows = await readingsFor({ blockId });
    expect(rows.map((r) => r.field_key)).toEqual([
      "current",
      "duration",
      "energy_shown",
    ]);
    const byField = new Map(rows.map((r) => [r.field_key, r]));
    expect(byField.get("current")!.native_unit).toBe("µA");
    expect(byField.get("current")!.value_numeric).toBe("135");
    expect(byField.get("duration")!.value_numeric).toBe("300.5");
    expect(byField.get("duration")!.decimals).toBe(1);
    expect(byField.get("current")!.machine_profile_id).toBe(SYNTHETIC_PROFILE_ID);
    expect(byField.get("current")!.machine_profile_version).toBe(SYNTHETIC_VERSION);
    expect(byField.get("current")!.recorded_by_practitioner_id).not.toBeNull();

    expect(byField.get("current")!.observation_source).toBe("practitioner-entered");
    expect(
      byField.get("energy_shown")!.observation_source,
      "a blanket practitioner-entered mutation must fail here",
    ).toBe("machine-displayed");

    expect(byField.get("current")!.group_key).toBe("g1");
    expect(byField.get("current")!.channels).toEqual([]);
  });

  await test.step("7: a reading cannot exist WITHOUT a capture", async () => {
    const before = await readingsFor({ blockId });
    let refused = false;
    try {
      await sql(
        `insert into public.treatment_setup_readings
           (studio_id, session_block_id, machine_profile_id, machine_profile_version,
            mode_key, group_key, field_key, value_numeric, native_unit, decimals,
            observation_source, revision)
         values ($1, $2, $3, $4, 'galvanic', 'g1', 'current', 999, 'µA', 0,
                 'practitioner-entered', 1)`,
        [seed.studioId, blockId, SYNTHETIC_PROFILE_ID, SYNTHETIC_VERSION],
      );
    } catch {
      refused = true;
    }
    expect(refused, "a reading with no capture was accepted").toBe(true);
    const after = await readingsFor({ blockId });
    expect(after).toEqual(before);

    const orphans = await sql<{ n: string }>(
      `select count(*)::text as n from public.treatment_setup_readings
        where capture_id is null`,
    );
    expect(orphans[0]!.n, "an orphan reading exists somewhere").toBe("0");
  });

  await test.step("7b: a mid-treatment change APPENDS a revision, through the UI", async () => {
    await page.getByTestId("machine-reading-record-change").click({ timeout: T });

    await expect(
      page.getByTestId("reading-current"),
      "a new capture must start empty, never from the capture just saved",
    ).toHaveValue("");
    await expect(page.getByTestId("reading-energy_shown")).toHaveValue("");

    await page.getByTestId("reading-current").fill("180");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });

    const caps = await sql<{ revision: number; fields: string }>(
      `select c.revision,
              (select count(*)::text from public.treatment_setup_readings r
                where r.capture_id = c.id) as fields
         from public.treatment_setup_captures c
        where c.session_block_id = $1 order by c.revision`,
      [blockId],
    );
    expect(caps.map((c) => [c.revision, c.fields])).toEqual([
      [1, "3"],
      [2, "2"],
    ]);

    const currents = await sql<{ revision: number; v: string }>(
      `select revision, value_numeric::text as v
         from public.treatment_setup_readings
        where session_block_id = $1 and field_key = 'current'
        order by revision`,
      [blockId],
    );
    expect(
      currents.map((r) => [r.revision, r.v]),
      "the earlier reading was overwritten instead of superseded",
    ).toEqual([
      [1, "135"],
      [2, "180"],
    ]);
  });

  await test.step("8: RELOAD — the remembered machine survives a fresh page load", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    await openMachinePanel(page);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await expect(page.getByTestId("machine-first-status")).toHaveAttribute(
      "data-persistence",
      "database",
      { timeout: T },
    );

    const remembered = await sql<{ default_machine_id: string | null }>(
      `select p.default_machine_id
         from public.practitioners p
        where p.studio_id = $1 and p.role = 'owner'`,
      [seed.studioId],
    );
    expect(remembered[0]?.default_machine_id).toBe(machineId);
  });

  await test.step("9: NEXT-VISIT RETRIEVAL — the prior setup is shown on a new visit", async () => {
    const next = await seedNextVisitForSameClient(seed.studioId, clientId);
    await page.goto(`/clients/${clientId}/sessions/${next.sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(prior).toContainText("Previous treatment");
    await expect(prior).toContainText(/reference only/i);
    await expect(prior).toContainText("Synthetic Demo Multineedle");

    await expect(prior.getByTestId("prior-setup-unit")).toHaveText("Room 1 demo", {
      timeout: T,
    });
    await expect(prior).toContainText("180");
    await expect(prior).toContainText("300.5");
    await expect(prior).toContainText("µA");
    await expect(prior).not.toContainText("135");
    await noOverflow(page);
  });

  await test.step("9b: ANOTHER client's chart does NOT show this setup", async () => {
    const stranger = await seedE2eDraftElectrolysisSession(seed);
    await page.goto(`/clients/${stranger.clientId}/sessions/${stranger.sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);
    await expect(
      page.getByTestId("machine-prior-setup"),
      "another client's chart showed this client's recorded setup",
    ).toHaveCount(0);
  });

  await test.step("10: BOTH revisions survive the new visit, unchanged", async () => {
    const rows = await sql<{ field_key: string; revision: number; v: string }>(
      `select field_key, revision, value_numeric::text as v
         from public.treatment_setup_readings
        where session_block_id = $1
        order by field_key, revision`,
      [blockId],
    );
    expect(
      rows.map((r) => [r.field_key, r.revision, r.v]),
      "a revision was lost or rewritten by the next visit",
    ).toEqual([
      ["current", 1, "135"],
      ["current", 2, "180"],
      ["duration", 1, "300.5"],
      ["duration", 2, "300.5"],
      ["energy_shown", 1, "12.25"],
    ]);
  });

  await test.step("13: TWO setting groups record distinct channels and values", async () => {
    const fresh = await seedNextVisitForSameClient(seed.studioId, clientId);
    await page.goto(`/clients/${clientId}/sessions/${fresh.sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });

    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(
        async () => {
          const rows = await sql<{ id: string }>(
            `select id from public.session_blocks
              where session_id = $1 and deleted_at is null order by sort_order limit 1`,
            [fresh.sessionId],
          );
          return rows[0]?.id ?? "";
        },
        { timeout: T, message: "the second visit's settings block never saved" },
      )
      .not.toBe("");
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    await openMachinePanel(page);
    await page.getByTestId("machine-select").selectOption(machineId);

    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("setting-group-g1-channel-2").click();
    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.0");

    await page.getByTestId("setting-group-add").click();
    await expect(page.getByTestId("setting-group-g2")).toBeVisible({ timeout: T });
    await expect(
      page.getByTestId("reading-g2-current"),
      "a new group must start empty - nothing is copied from its sibling",
    ).toHaveValue("");
    await page.getByTestId("setting-group-g2-channel-3").click();
    await page.getByTestId("setting-group-g2-channel-4").click();
    await page.getByTestId("reading-g2-current").fill("80");
    await page.getByTestId("reading-g2-duration").fill("240.0");

    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });

    const second = await sql<{
      group_key: string;
      channels: number[];
      revision: number;
      v: string;
    }>(
      `select c.group_key, c.channels, c.revision, r.value_numeric::text as v
         from public.treatment_setup_captures c
         join public.treatment_setup_readings r on r.capture_id = c.id
        where c.studio_id = $1 and r.field_key = 'current'
          and c.session_block_id <> $2
        order by c.group_key`,
      [seed.studioId, blockId],
    );
    expect(second.map((r) => r.group_key)).toEqual(["g1", "g2"]);
    expect(second[0]!.channels).toEqual([1, 2]);
    expect(second[1]!.channels).toEqual([3, 4]);
    expect(second[0]!.v).toBe("120");
    expect(second[1]!.v).toBe("80");
    expect(second[0]!.revision).toBe(1);
    expect(second[1]!.revision).toBe(1);

    const after = await seedNextVisitForSameClient(seed.studioId, clientId);
    await page.goto(`/clients/${clientId}/sessions/${after.sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(prior, "group 1's probes").toContainText("Channels 1, 2", {
      timeout: T,
    });
    await expect(prior, "group 2's probes must not be hidden").toContainText(
      "Channels 3, 4",
      { timeout: T },
    );
    await expect(prior).toContainText("120");
    await expect(prior).toContainText("80");
  });

  await test.step("11: a FAILED selection write is reported, and changes nothing stored", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    await openMachinePanel(page);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });

    await page.getByTestId("machine-select").selectOption("");
    await expect(page.getByTestId("machine-select")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("machine-first-status")).toContainText(
      "nothing yet",
      { timeout: T },
    );
    const cleared = await sql<{ default_machine_id: string | null }>(
      `select p.default_machine_id from public.practitioners p
        where p.studio_id = $1 and p.role = 'owner'`,
      [seed.studioId],
    );
    expect(cleared[0]?.default_machine_id, "the clear really persisted").toBeNull();

    await sql(`update public.studio_machines set retired_at = now() where id = $1`, [
      machineId,
    ]);

    await page.getByTestId("machine-select").selectOption(machineId);

    await expect(page.getByTestId("machine-selection-not-remembered")).toBeVisible({
      timeout: T,
    });

    await expect(page.getByTestId("machine-first-status")).toContainText(
      "nothing yet",
      { timeout: T },
    );
    const after = await sql<{ default_machine_id: string | null }>(
      `select p.default_machine_id from public.practitioners p
        where p.studio_id = $1 and p.role = 'owner'`,
      [seed.studioId],
    );
    expect(
      after[0]?.default_machine_id,
      "a refused write must leave the stored selection alone",
    ).toBeNull();
  });

  await test.step("12: the RETIRED unit is still NAMED in next-visit guidance", async () => {
    const next = await seedNextVisitForSameClient(seed.studioId, clientId);
    await page.goto(`/clients/${clientId}/sessions/${next.sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });

    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(
      prior.getByTestId("prior-setup-unit"),
      "a retired unit must still be nameable: that is what machinesByIds is for",
    ).toHaveText("Room 1 demo", { timeout: T });

    await expect(
      page.getByTestId("machine-select").locator(`option[value="${machineId}"]`),
    ).toHaveCount(0);

    const stillRetired = await sql<{ retired: boolean }>(
      `select retired_at is not null as retired from public.studio_machines where id = $1`,
      [machineId],
    );
    expect(stillRetired[0]?.retired, "the unit really is out of service").toBe(true);
  });
});
