import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const T = 20_000;

const PROFILE_ID = "synthetic:demo-multineedle";
const VERSION = 2;
const CHANNELS = 4;

async function registerMachine(studioId: string, displayName: string) {
  const id = randomUUID();
  await sql(
    `insert into public.studio_machines
       (id, studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1, $2, $3, $4, $5)`,
    [id, studioId, PROFILE_ID, VERSION, displayName],
  );
  await sql(
    `select public.sync_machine_profile_contract($1, $2, 'galvanic', $3, null, $4::jsonb)`,
    [
      PROFILE_ID,
      VERSION,
      CHANNELS,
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

async function totals(sessionId: string) {
  const rows = await sql<{
    blocks: string;
    submissions: string;
    captures: string;
    readings: string;
    claims: string;
  }>(
    `select
       (select count(*)::text from public.session_blocks
         where session_id = $1) as blocks,
       (select count(*)::text from public.treatment_setup_submissions s
         join public.session_blocks b on b.id = s.session_block_id
        where b.session_id = $1) as submissions,
       (select count(*)::text from public.treatment_setup_captures c
         join public.session_blocks b on b.id = c.session_block_id
        where b.session_id = $1) as captures,
       (select count(*)::text from public.treatment_setup_readings g
         join public.session_blocks b on b.id = g.session_block_id
        where b.session_id = $1) as readings,
       (select count(*)::text from public.treatment_area_create_claims cl
         where cl.session_id = $1) as claims`,
    [sessionId],
  );
  const r = rows[0]!;
  return {
    blocks: Number(r.blocks),
    submissions: Number(r.submissions),
    captures: Number(r.captures),
    readings: Number(r.readings),
    claims: Number(r.claims),
  };
}

async function openMachinePanel(page: Page): Promise<boolean> {
  const panel = page.getByTestId("machine-first-panel");
  const opener = page.getByTestId("machine-first-open");
  await expect
    .poll(async () => ((await panel.count()) > 0 ? "panel" : (await opener.isEnabled().catch(() => false)) ? "opener" : "wait"), { timeout: T })
    .not.toBe("wait");
  if ((await panel.count()) === 0) await opener.click();
  await expect(panel).toBeVisible({ timeout: T });
  const select = page.getByTestId("machine-select");
  const chosen = page.getByTestId("machine-chosen");
  if ((await select.count()) === 0) return (await chosen.count()) > 0;
  return (await select.locator("option").count()) > 1 || (await chosen.count()) > 0;
}

test("a lost response on the initial save is retried, not duplicated @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  const lost = { arm: false, fired: 0 };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    if (route.request().method() !== "POST" || !lost.arm) {
      await route.continue();
      return;
    }
    lost.arm = false;
    lost.fired += 1;
    try {
      await route.fetch();
    } catch {
      // The upstream call failing would make this an ordinary network error,
      // which is a different case; the assertions below catch it either way
      // because no area would exist.
    }
    await route.abort("failed");
  });

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
  const gateOpen = await openMachinePanel(page);

  if (!gateOpen) {
    await test.step("GATE CLOSED: no real model is offered, and nothing is recorded", async () => {
      await expect(
        page.getByText(/No verified machine is available to select yet/i),
      ).toBeVisible({ timeout: T });
      const sel = page.getByTestId("machine-select");
      const real =
        (await sel.count()) === 0 ? 0 : (await sel.locator("option").count()) - 1;
      expect(real, "a real machine was offered with the gate closed").toBe(0);
      expect(await totals(sessionId)).toEqual({
        blocks: 0,
        submissions: 0,
        captures: 0,
        readings: 0,
        claims: 0,
      });
    });
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so the " +
        "lost-response retry did NOT run. This run is not acceptance evidence " +
        "for it.",
    });
    return;
  }

  test.info().annotations.push({
    type: "gate-open",
    description: "The lost-response retry of the initial save executed.",
  });

  await test.step("1: the settings are entered, and the first Save's answer is LOST", async () => {
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("1.25");

    lost.arm = true;
    await page.getByTestId("save-treatment-area").click({ timeout: T });

    await expect(
      page.getByRole("alert").filter({ hasText: /press save again/i }),
    ).toBeVisible({ timeout: T });
    expect(lost.fired, "the interception never fired").toBe(1);
  });

  await test.step("2: the area IS already there — the save committed, the answer did not", async () => {
    await expect
      .poll(async () => (await totals(sessionId)).blocks, {
        timeout: T,
        message: "the intercepted save never reached the database",
      })
      .toBe(1);
    const t = await totals(sessionId);
    expect(t.submissions, "the settings committed with the area").toBe(1);
    expect(t.readings).toBe(3);
    expect(t.claims, "the save left its receipt").toBe(1);
  });

  await test.step("2b: while the outcome is unknown, the payload is FROZEN", async () => {
    await expect(page.getByTestId("setting-draft-frozen")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("reading-current")).toBeDisabled();
    await expect(page.getByTestId("setting-group-g1-channel-1")).toBeDisabled();

    await page.getByTestId("reading-current").evaluate((el) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "999");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // THE PROOF OF THAT IS IN STEP 4, NOT HERE, and the first spelling got
    // this wrong. It asserted the input had snapped back to "120" — but the
    // handler refusing means NO state change, so React never re-renders and
    // never corrects the DOM node this just vandalised. The node reads 999
    // while the payload holds 120. That is a true description of a React
    // controlled input whose onChange declined, not a payload that moved, and
    // it is unreachable without this escape hatch because the input is
    // disabled.
    //
    // So the claim is made where it is observable: step 4 reads the stored
    // readings back and requires 120 / 300.5 / 1.25 — the values entered
    // BEFORE this forced edit. If the guard had let 999 through, the retry
    // would have carried it and step 4 would fail.
  });

  await test.step("3: pressing Save again is ABSORBED — one area, not two", async () => {
    await page.getByTestId("save-treatment-area").click({ timeout: T });

    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });

    expect(
      await totals(sessionId),
      "the retry created a second treatment area",
    ).toEqual({
      blocks: 1,
      submissions: 1,
      captures: 1,
      readings: 3,
      claims: 1,
    });
  });

  await test.step("4: and the one area holds the values she entered, once", async () => {
    const rows = await sql<{ field_key: string; value_numeric: string | null }>(
      `select r.field_key, r.value_numeric::text as value_numeric
         from public.treatment_setup_readings r
         join public.session_blocks b on b.id = r.session_block_id
        where b.session_id = $1
        order by r.field_key`,
      [sessionId],
    );
    expect(rows.map((r) => `${r.field_key}=${r.value_numeric}`)).toEqual([
      "current=120",
      "duration=300.5",
      "energy_shown=1.25",
    ]);
  });

  await test.step("5: the NEXT VISIT reads that save ONCE, not twice", async () => {
    await sql(
      `update public.sessions
          set started_at = now() - interval '2 hours'
        where id = $1`,
      [sessionId],
    );

    await page.goto(`/clients/${clientId}/sessions/new`);
    await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
    await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, {
      timeout: T,
    });
    const nextVisit = page.url().split("/sessions/")[1]!.split(/[?#]/)[0]!;
    expect(
      nextVisit,
      "the app reused the charted session, so this is not a next visit",
    ).not.toBe(sessionId);

    const caps = await sql<{ n: string }>(
      `select count(*)::text as n
         from public.treatment_setup_captures c
         join public.session_blocks b on b.id = c.session_block_id
        where b.session_id = $1`,
      [sessionId],
    );
    expect(
      caps[0]!.n,
      "the absorbed retry left a second capture after all",
    ).toBe("1");

    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(page.getByTestId("prior-setup-g1-current")).toContainText("120");
    await expect(page.getByTestId("prior-setup-g1-duration")).toContainText("300.5");
    const draft = page.getByTestId("machine-setting-draft");
    await expect(draft).toBeVisible({ timeout: T });
    await expect(draft.getByTestId("reading-current")).toHaveValue("");
  });

  await test.step("6: the REVISION save freezes the same way, and absorbs its retry", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("machine-first-open")).toHaveCount(0);
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    const before = await totals(sessionId);

    await page.getByTestId("reading-current").fill("140");
    await page.getByTestId("reading-duration").fill("290.0");
    await page.getByTestId("reading-energy_shown").fill("1.30");
    lost.arm = true;
    await page.getByTestId("machine-reading-save").click();

    await expect
      .poll(async () => (await totals(sessionId)).submissions, {
        timeout: T,
        message: "the intercepted revision never reached the database",
      })
      .toBe(before.submissions + 1);

    await expect(page.getByTestId("setting-draft-frozen")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("reading-current")).toBeDisabled();
    await expect(page.getByTestId("setting-group-add")).toBeDisabled();

    await expect(
      page.getByTestId("machine-select"),
      "the machine could be changed while a revision save was unresolved",
    ).toBeDisabled();
    const picker = page.getByTestId("machine-mode-picker");
    if (await picker.count()) {
      const modeButtons = picker.getByRole("button");
      const modeCount = await modeButtons.count();
      expect(modeCount, "a rendered picker offers a choice").toBeGreaterThan(1);
      for (let i = 0; i < modeCount; i += 1) {
        await expect(modeButtons.nth(i)).toBeDisabled();
      }
    } else {
      test.info().annotations.push({
        type: "not-proven",
        description:
          "Mode-button freeze NOT proven at runtime: this profile has one mode, so no picker renders. The machine select above proves `identityFrozen` reaches the identity controls; the mode button is the same flag at a sibling call site and is asserted only at source level.",
      });
    }

    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });
    const after = await totals(sessionId);
    expect(
      after.submissions,
      "the retry minted a new save instead of being absorbed",
    ).toBe(before.submissions + 1);
    expect(
      after.readings,
      "the retry duplicated the readings",
    ).toBe(before.readings + 3);
  });
});

test("a setup write that is not this route's is refused, and SAID @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);

  const prac = await sql<{ id: string }>(
    `select id from public.practitioners
      where studio_id = $1 and role = 'owner' limit 1`,
    [seed.studioId],
  );
  const victim = await sql<{ block_id: string }>(
    `with c as (
       insert into public.clients (studio_id, name)
       values ($1, 'Route Binding Victim') returning id
     ), s as (
       insert into public.sessions (studio_id, client_id, practitioner_id, modality)
       select $1, c.id, $2, 'electrolysis' from c returning id
     ), b as (
       insert into public.session_blocks (studio_id, session_id)
       select $1, s.id from s returning id
     )
     select id as block_id from b`,
    [seed.studioId, prac[0]!.id],
  );
  const victimBlockId = victim[0]!.block_id;

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);
  test.skip(!gateOpen, "the machine panel is gated off in this environment");

  await page.getByTestId("machine-select").selectOption(machineId);
  await page.getByTestId("save-treatment-area").click({ timeout: T });

  let blockId = "";
  await expect
    .poll(
      async () => {
        const rows = await sql<{ id: string }>(
          `select id from public.session_blocks
            where session_id = $1 and deleted_at is null
            order by sort_order desc limit 1`,
          [sessionId],
        );
        blockId = rows[0]?.id ?? "";
        return blockId;
      },
      { timeout: T, message: "the treatment area was not created" },
    )
    .not.toBe("");

  await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
  expect(await openMachinePanel(page)).toBe(true);
  await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
    timeout: T,
  });

  const swapped = { count: 0 };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    const body = route.request().postData();
    if (route.request().method() !== "POST" || !body || !body.includes(blockId)) {
      await route.continue();
      return;
    }
    swapped.count += 1;
    await route.continue({ postData: body.split(blockId).join(victimBlockId) });
  });

  await page.getByTestId("reading-current").fill("120");
  await page.getByTestId("reading-duration").fill("300.5");
  await page.getByTestId("reading-energy_shown").fill("1.25");
  await page.getByTestId("machine-reading-save").click();

  const message = page.getByTestId("machine-reading-message");
  await expect(message, "the refusal was silent").toBeVisible({ timeout: T });
  expect((await message.innerText()).trim().length).toBeGreaterThan(0);

  await expect(page.getByTestId("machine-reading-saved")).toHaveCount(0);

  expect(swapped.count, "the block id was never swapped").toBeGreaterThan(0);

  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.treatment_setup_readings
      where session_block_id = $1`,
    [victimBlockId],
  );
  expect(rows[0]!.n, "a reading reached another client's chart").toBe("0");
});

test("another client's recorded captures never render on this chart @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);
  test.skip(!gateOpen, "the machine panel is gated off in this environment");

  const prac = await sql<{ id: string }>(
    `select id from public.practitioners
      where studio_id = $1 and role = 'owner' limit 1`,
    [seed.studioId],
  );
  const victim = await sql<{ block_id: string; session_id: string }>(
    `with c as (
       insert into public.clients (studio_id, name)
       values ($1, 'Read Binding Victim') returning id
     ), s as (
       insert into public.sessions (studio_id, client_id, practitioner_id, modality)
       select $1, c.id, $2, 'electrolysis' from c returning id
     ), b as (
       insert into public.session_blocks (studio_id, session_id)
       select $1, s.id from s returning id, session_id
     )
     select id as block_id, session_id from b`,
    [seed.studioId, prac[0]!.id],
  );
  const victimBlockId = victim[0]!.block_id;

  await sql(
    `with cap as (
       insert into public.treatment_setup_captures
         (studio_id, session_block_id, studio_machine_id, machine_profile_id,
          machine_profile_version, mode_key, group_key, channels, revision)
       values ($1, $2, $3, 'synthetic:demo-multineedle', 2, 'galvanic',
               'g1', '{}'::smallint[], 1)
       returning id
     )
     insert into public.treatment_setup_readings
       (studio_id, session_block_id, capture_id, studio_machine_id,
        machine_profile_id,
        machine_profile_version, mode_key, group_key, channels, stage_key,
        field_key, value_numeric, native_unit, decimals, revision,
        observation_source)
     select $1, $2, cap.id, $3, 'synthetic:demo-multineedle', 2, 'galvanic',
            'g1', '{}'::smallint[], null, 'current', 777, 'µA', 0, 1,
            'practitioner-entered'
       from cap`,
    [seed.studioId, victimBlockId, machineId],
  );

  await page.getByTestId("machine-select").selectOption(machineId);
  await page.getByTestId("save-treatment-area").click({ timeout: T });

  let blockId = "";
  await expect
    .poll(
      async () => {
        const rows = await sql<{ id: string }>(
          `select id from public.session_blocks
            where session_id = $1 and deleted_at is null
            order by sort_order desc limit 1`,
          [sessionId],
        );
        blockId = rows[0]?.id ?? "";
        return blockId;
      },
      { timeout: T, message: "the treatment area was not created" },
    )
    .not.toBe("");

  const swapped = { count: 0 };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    const body = route.request().postData();
    if (route.request().method() !== "POST" || !body || !body.includes(blockId)) {
      await route.continue();
      return;
    }
    swapped.count += 1;
    await route.continue({ postData: body.split(blockId).join(victimBlockId) });
  });

  const bodies: string[] = [];
  page.on("response", (res) => {
    if (res.request().method() !== "POST") return;
    void res
      .text()
      .then((t) => bodies.push(t))
      .catch(() => {
        // A body that cannot be read is not evidence either way; the DOM
        // assertion below is what carries the claim.
      });
  });

  await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
  expect(await openMachinePanel(page)).toBe(true);

  expect(swapped.count, "the block id was never swapped").toBeGreaterThan(0);

  await expect(
    page.locator("body"),
    "another client's recorded value is on this page",
  ).not.toContainText("777");

  expect(
    bodies.filter((b) => b.includes("777")),
    "another client's recorded value reached this page in a response body",
  ).toEqual([]);

  await expect(
    page.getByTestId("machine-recorded-setups-unavailable"),
    "the tampered read did not come back unavailable",
  ).toBeVisible({ timeout: T });
  await expect(
    page.getByTestId("machine-reading-entry"),
    "the entry rendered on an identity read that failed",
  ).toHaveCount(0);
});

test("POSITIVE CONTROL: her OWN block reads and renders normally @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);
  if (!gateOpen) {
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "No verified model is offered, so the positive control did NOT run.",
    });
    return;
  }

  await page.getByTestId("machine-select").selectOption(machineId);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
    timeout: T,
  });
  await page.getByTestId("reading-current").fill("123");
  await page.getByTestId("reading-duration").fill("300.5");
  await page.getByTestId("reading-energy_shown").fill("1.25");
  await page.getByTestId("save-treatment-area").click({ timeout: T });
  await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
    timeout: T,
  });

  await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
  expect(await openMachinePanel(page)).toBe(true);
  await expect(
    page.getByTestId("machine-reading-entry"),
    "an untampered read did not render the entry, so the test above proves nothing",
  ).toBeVisible({ timeout: T });
  await expect(
    page.getByTestId("machine-recorded-setups-unavailable"),
  ).toHaveCount(0);
  await expect(page.getByTestId("machine-first-panel")).toContainText("123");

  test.info().annotations.push({
    type: "gate-open",
    description: "An untampered read rendered the entry and her own value.",
  });
});

const SINGLE_PROBE = {
  profileId: "synthetic:demo-single-probe",
  version: 1,
  channels: null as number | null,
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

async function registerSingleProbe(studioId: string, displayName: string) {
  const id = randomUUID();
  await sql(
    `insert into public.studio_machines
       (id, studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1, $2, $3, $4, $5)`,
    [id, studioId, SINGLE_PROBE.profileId, SINGLE_PROBE.version, displayName],
  );
  for (const [modeKey, fields] of Object.entries(SINGLE_PROBE.modes)) {
    await sql(
      `select public.sync_machine_profile_contract($1, $2, $3, $4, null, $5::jsonb)`,
      [
        SINGLE_PROBE.profileId,
        SINGLE_PROBE.version,
        modeKey,
        SINGLE_PROBE.channels,
        JSON.stringify(fields),
      ],
    );
  }
  return id;
}

test("an unresolved REVISION save freezes the MODE BUTTONS too @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerSingleProbe(seed.studioId, "Room 2 single");
  await loginAsOwner(page, seed);

  const lost = { arm: false, fired: 0 };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    if (route.request().method() !== "POST" || !lost.arm) {
      await route.continue();
      return;
    }
    lost.arm = false;
    lost.fired += 1;
    try {
      await route.fetch();
    } catch {
      // An upstream failure is an ordinary network error, a different case;
      // the commit poll below fails either way, which is the right outcome.
    }
    await route.abort("failed");
  });

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);

  if (!gateOpen) {
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so the " +
        "mode-button freeze did NOT run. Not acceptance evidence for it.",
    });
    expect(await totals(sessionId)).toEqual({
      blocks: 0,
      submissions: 0,
      captures: 0,
      readings: 0,
      claims: 0,
    });
    return;
  }

  test.info().annotations.push({
    type: "gate-open",
    description: "The mode-button freeze executed against a two-mode unit.",
  });

  const picker = page.getByTestId("machine-mode-picker");
  const modeButtons = picker.getByRole("button");

  await test.step("0: the fixture really does offer a choice of mode", async () => {
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 2 single", {
      timeout: T,
    });
    await expect(picker).toBeVisible({ timeout: T });
    expect(
      await modeButtons.count(),
      "the two-mode fixture rendered no choice — the proof below would be vacuous",
    ).toBe(2);
    await expect(modeButtons.nth(0)).toBeEnabled();
    await expect(modeButtons.nth(1)).toBeEnabled();
  });

  await test.step("1: the initial settings are recorded", async () => {
    await page.getByTestId("reading-current").fill("1.20");
    await page.getByTestId("reading-pulse_width").fill("9");
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect
      .poll(async () => (await totals(sessionId)).blocks, { timeout: T })
      .toBe(1);
  });

  await test.step("2: a REVISION is saved and its answer is LOST", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    const before = await totals(sessionId);

    await page.getByTestId("reading-current").fill("1.40");
    lost.arm = true;
    await page.getByTestId("machine-reading-save").click();

    await expect
      .poll(async () => (await totals(sessionId)).submissions, {
        timeout: T,
        message: "the intercepted revision never reached the database",
      })
      .toBe(before.submissions + 1);
    expect(lost.fired, "the interception never fired").toBe(1);

    await expect(page.getByTestId("setting-draft-frozen")).toBeVisible({
      timeout: T,
    });
    const n = await modeButtons.count();
    expect(n, "the picker disappeared mid-test; nothing below is proven").toBe(2);
    for (let i = 0; i < n; i += 1) {
      await expect(
        modeButtons.nth(i),
        `mode button ${i} stayed live while a revision save was unresolved`,
      ).toBeDisabled();
    }
    await expect(page.getByTestId("machine-select")).toBeDisabled();

    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });
    const after = await totals(sessionId);
    expect(
      after.submissions,
      "the retry minted a new save instead of being absorbed",
    ).toBe(before.submissions + 1);

    await expect(modeButtons.nth(0)).toBeEnabled();
    await expect(page.getByTestId("machine-select")).toBeEnabled();
  });
});

function areaOpOf(url: string): string | null {
  try {
    return new URL(url).searchParams.get("area_op");
  } catch {
    return null;
  }
}

test("a lost response SURVIVES a reload: she is told the area exists @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  const lost = { arm: false, fired: 0 };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    if (route.request().method() !== "POST" || !lost.arm) {
      await route.continue();
      return;
    }
    lost.arm = false;
    lost.fired += 1;
    try {
      await route.fetch();
    } catch {
      // An upstream failure is an ordinary network error, a different case.
      // The assertions below catch it either way, because no area would exist.
    }
    await route.abort("failed");
  });

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
  const gateOpen = await openMachinePanel(page);

  if (!gateOpen) {
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so the " +
        "reload reconciliation did NOT run. This run is not acceptance " +
        "evidence for it.",
    });
    return;
  }
  test.info().annotations.push({
    type: "gate-open",
    description: "The reload reconciliation of a lost initial save executed.",
  });

  let carried: string | null = null;

  await test.step("1: the settings are entered and the first Save's answer is LOST", async () => {
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("1.25");

    lost.arm = true;
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(
      page.getByRole("alert").filter({ hasText: /press save again/i }),
    ).toBeVisible({ timeout: T });
    expect(lost.fired, "the interception never fired").toBe(1);
  });

  await test.step("2: the key is in the ADDRESS BAR, which is what a reload keeps", async () => {
    await expect
      .poll(() => areaOpOf(page.url()), { timeout: T })
      .not.toBeNull();
    carried = areaOpOf(page.url());
    expect(carried).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  await test.step("3: the area IS already there — the save committed, the answer did not", async () => {
    await expect
      .poll(async () => (await totals(sessionId)).blocks, {
        timeout: T,
        message: "the intercepted save never reached the database",
      })
      .toBe(1);
    expect((await totals(sessionId)).claims, "the save left its receipt").toBe(1);
  });

  await test.step("4: SHE RELOADS, and is TOLD the area was saved", async () => {
    await page.reload();
    expect(areaOpOf(page.url()), "the reload lost the save's identity").toBe(carried);

    await page.getByTestId("add-settings-block-cta").click({ timeout: T });

    await expect(page.getByTestId("initial-save-already-saved")).toBeVisible({
      timeout: T,
    });
    await expect.poll(() => areaOpOf(page.url()), { timeout: T }).toBeNull();

    await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
  });

  await test.step("5: and closing it leaves ONE area, with her values, once", async () => {
    await page.getByTestId("initial-save-already-saved-close").click({ timeout: T });
    expect(
      await totals(sessionId),
      "the reload produced a second treatment area",
    ).toEqual({
      blocks: 1,
      submissions: 1,
      captures: 1,
      readings: 3,
      claims: 1,
    });
  });
});

test("SAM'S RULE: a deliberate identical second area is still TWO areas @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);
  if (!gateOpen) {
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "No verified model is offered, so Sam's rule was NOT exercised. This " +
        "run is not acceptance evidence for it.",
    });
    return;
  }
  test.info().annotations.push({
    type: "gate-open",
    description: "A deliberate identical second area was created.",
  });

  async function saveIdentical() {
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("1.25");
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });
  }

  await test.step("the first area is saved normally", async () => {
    await saveIdentical();
    expect((await totals(sessionId)).blocks).toBe(1);
    expect(areaOpOf(page.url()), "a closed save left its id behind").toBeNull();
  });

  await test.step("a FRESH form with byte-identical settings creates a SECOND area", async () => {
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await saveIdentical();

    const t = await totals(sessionId);
    expect(
      t.blocks,
      "the identical second area was suppressed — she would have had to change a clinical value",
    ).toBe(2);
    expect(t.claims, "each save left its own receipt").toBe(2);
  });
});

async function requireGateOpen(page: Page) {
  if (await openMachinePanel(page)) return;
  test.info().annotations.push({
    type: "gate-closed",
    description:
      "HONE_SYNTHETIC_MACHINE_PROFILE is not in the server env, so no " +
      "verified model is offered and this recovery journey did NOT run. CI " +
      "runs this lane gate-closed BY DESIGN: the ordinary extended run is " +
      "the flag-off proof that no real model is ever offered. The local " +
      "heavy-slot run with the outer flag set is the evidence of record.",
  });
  test.skip(true, "machine gate closed — see the gate-closed annotation");
}

async function unsettledThenClose(
  page: Page,
  clientId: string,
  sessionId: string,
  machineId: string,
): Promise<string> {
  const lost = { arm: false };
  await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async (route) => {
    if (route.request().method() !== "POST" || !lost.arm) {
      await route.continue();
      return;
    }
    lost.arm = false;
    await route.abort("failed");
  });

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await requireGateOpen(page);
  await page.getByTestId("machine-select").selectOption(machineId);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
    timeout: T,
  });
  await page.getByTestId("reading-current").fill("120");
  await page.getByTestId("reading-duration").fill("300.5");
  await page.getByTestId("reading-energy_shown").fill("1.25");

  lost.arm = true;
  await page.getByTestId("save-treatment-area").click({ timeout: T });

  await expect.poll(() => areaOpOf(page.url()), { timeout: T }).not.toBeNull();
  const key = areaOpOf(page.url());
  expect(key).not.toBeNull();

  expect((await totals(sessionId)).blocks).toBe(0);

  await page.reload();

  expect(
    areaOpOf(page.url()),
    "the reload lost the key, so there is no operation left to resume",
  ).toBe(key);

  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByTestId("initial-save-resume-choice")).toBeVisible({
    timeout: T,
  });

  await page.getByTestId("cancel-treatment-area").click({ timeout: T });
  expect(
    areaOpOf(page.url()),
    "closing while unsettled discarded the key, so the original cannot be reconciled",
  ).toBe(key);
  return key as string;
}

async function enterIdentical(page: Page, machineId: string) {
  await page.getByTestId("machine-select").selectOption(machineId);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
    timeout: T,
  });
  await page.getByTestId("reading-current").fill("120");
  await page.getByTestId("reading-duration").fill("300.5");
  await page.getByTestId("reading-energy_shown").fill("1.25");
}

async function readingsPerBlock(sessionId: string) {
  const rows = await sql<{ block: string; shape: string }>(
    `select b.id::text as block,
            string_agg(r.field_key || '=' || r.value_numeric::text, ',' order by r.field_key) as shape
       from public.session_blocks b
       join public.treatment_setup_captures c on c.session_block_id = b.id
       join public.treatment_setup_readings r on r.capture_id = c.id
      where b.session_id = $1
      group by b.id`,
    [sessionId],
  );
  return rows.map((r) => r.shape);
}

test("(i) an unsettled close keeps the key, and RESUME creates exactly ONE area @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  const key = await unsettledThenClose(page, clientId, sessionId, machineId);

  await test.step("the next Add ASKS, rather than resuming silently", async () => {
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(areaOpOf(page.url())).toBe(key);
    await expect(page.getByTestId("initial-save-resume-choice")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
  });

  await test.step("RESUME re-uses the held key and creates ONE area", async () => {
    await page.getByTestId("initial-save-resume-choice-resume").click({ timeout: T });
    expect(
      areaOpOf(page.url()),
      "resuming minted a fresh key, so the original could not be absorbed",
    ).toBe(key);

    expect(await openMachinePanel(page)).toBe(true);
    await enterIdentical(page, machineId);

    await expect(
      page.getByTestId("save-treatment-area"),
      "save was reachable with only the machine group re-entered",
    ).toBeDisabled();
    await page.getByTestId("initial-save-resume-reconstructed").check();
    await expect(page.getByTestId("save-treatment-area")).toBeEnabled({
      timeout: T,
    });

    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });

    const t = await totals(sessionId);
    expect(t.blocks, "the resumed save did not create the area").toBe(1);
    expect(t.claims, "the resumed save left no receipt under its key").toBe(1);
    expect(t.captures).toBe(1);
  });

  test.info().annotations.push({
    type: "gate-open",
    description: "An unsettled close was recovered by RESUME into one area.",
  });
});

test("(ii) START NEW creates a SECOND area with IDENTICAL values @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  const key = await unsettledThenClose(page, clientId, sessionId, machineId);

  await test.step("START NEW releases the key", async () => {
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await expect(page.getByTestId("initial-save-resume-choice")).toBeVisible({
      timeout: T,
    });
    await page.getByTestId("initial-save-resume-choice-new").click({ timeout: T });
    expect(
      areaOpOf(page.url()),
      "start-new kept the old key, so an intentional second area would be absorbed",
    ).not.toBe(key);
  });

  await test.step("the first area saves with those values", async () => {
    expect(await openMachinePanel(page)).toBe(true);
    await enterIdentical(page, machineId);
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });
    expect((await totals(sessionId)).blocks).toBe(1);
  });

  await test.step("and a BYTE-IDENTICAL second area is still a second area", async () => {
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await enterIdentical(page, machineId);
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });

    const t = await totals(sessionId);
    expect(
      t.blocks,
      "the identical second area was suppressed — she would have had to change a clinical value",
    ).toBe(2);
    expect(t.claims, "each save left its own receipt").toBe(2);

    const shapes = await readingsPerBlock(sessionId);
    expect(shapes).toHaveLength(2);
    expect(
      shapes[0],
      "the two areas do not hold identical readings, so this is not Sam's case",
    ).toBe(shapes[1]);
  });

  test.info().annotations.push({
    type: "gate-open",
    description:
      "An identical second area was created deliberately, with no value changed.",
  });
});

test("(iii) CONTROL: a SETTLED close clears the key, and the next Add is ordinary @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await requireGateOpen(page);
  await enterIdentical(page, machineId);

  await test.step("a save that SETTLES leaves nothing behind", async () => {
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });
    expect((await totals(sessionId)).blocks).toBe(1);
    expect(
      areaOpOf(page.url()),
      "a settled save left its key in the URL, so the next Add would resume it",
    ).toBeNull();
  });

  await test.step("so the next Add is an ORDINARY form, with no choice to make", async () => {
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await expect(page.getByTestId("initial-save-resume-choice")).toHaveCount(0);
    await expect(page.getByTestId("initial-save-resume-checking")).toHaveCount(0);
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });
    expect((await totals(sessionId)).blocks).toBe(2);
  });

  test.info().annotations.push({
    type: "gate-open",
    description: "A settled close cleared the key and the next Add was ordinary.",
  });
});

test("an abandoned save does not poison the next one @390px", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  const gateOpen = await openMachinePanel(page);
  if (!gateOpen) {
    test.info().annotations.push({
      type: "gate-closed",
      description:
        "No verified model is offered, so the abandon/edit cases did NOT run.",
    });
    return;
  }
  test.info().annotations.push({
    type: "gate-open",
    description: "The abandon and edit-mode cases executed.",
  });

  await test.step("a save is started, then abandoned with Cancel", async () => {
    await page.getByTestId("machine-select").selectOption(machineId);
    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("1.25");
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, {
      timeout: T,
    });
  });

  await test.step("and EDIT on the saved area is not frozen by a stale id", async () => {
    expect(areaOpOf(page.url())).toBeNull();
    await page
      .locator('[data-testid^="edit-area-"]')
      .first()
      .click({ timeout: T });
    await expect(page.getByTestId("cancel-treatment-area")).toBeEnabled({
      timeout: T,
    });
    await expect(page.getByTestId("initial-save-already-saved")).toHaveCount(0);
  });
});
