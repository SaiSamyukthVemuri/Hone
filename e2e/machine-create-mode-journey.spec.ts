import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { fetchUpstreamOnce, totalRetries } from "./helpers/upstream-fetch";
import { APILUS_3G_NATIVE_FIXTURES, APILUS_3G_TEXT_FIXTURES } from "../lib/machines/apilus-3g-fixtures";
import { modeFields } from "../lib/machines/profile-contract";
import { planContractPublication } from "../lib/machines/contract-publication";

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

async function capturesFor(blockId: string) {
  return sql<{
    group_key: string;
    revision: number;
    setup_submission_id: string | null;
    channels: number[];
    recorded_at: string;
  }>(
    `select group_key, revision, setup_submission_id, channels,
            recorded_at::text as recorded_at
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
    observation_source: string;
  }>(
    `select group_key, field_key, value_numeric::text as value_numeric,
            native_unit, decimals, observation_source
       from public.treatment_setup_readings
      where session_block_id = $1
      order by group_key, field_key`,
    [blockId],
  );
}

async function readingsInStudio(studioId: string) {
  return sql<{ field_key: string }>(
    `select field_key from public.treatment_setup_readings where studio_id = $1`,
    [studioId],
  );
}

async function seedNextVisit(studioId: string, clientId: string) {
  const prac = (
    await sql<{ id: string }>(
      `select id from public.practitioners
        where studio_id = $1 and role = 'owner' limit 1`,
      [studioId],
    )
  )[0]!;
  const rows = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, client_id, practitioner_id, modality)
     values ($1, $2, $3, 'electrolysis') returning id`,
    [studioId, clientId, prac.id],
  );
  return rows[0]!.id;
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

async function openCreateForm(page: Page, clientId: string, sessionId: string) {
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
}

async function openMachinePanel(page: Page): Promise<boolean> {
  const panel = page.getByTestId("machine-first-panel");
  await expect(page.getByTestId("machine-first-trigger").or(panel)).toBeVisible({ timeout: T });
  if (!(await panel.isVisible())) {
    await page.getByTestId("machine-first-open").click({ timeout: 3000 }).catch(() => undefined);
  }
  await expect(panel).toBeVisible({ timeout: T });

  const select = page.getByTestId("machine-select");
  const chosen = page.getByTestId("machine-chosen");
  if ((await select.count()) === 0) return (await chosen.count()) > 0;
  return (await select.locator("option").count()) > 1 || (await chosen.count()) > 0;
}

test("create mode: choose the machine, save the block, record one save, retrieve it next visit @390px", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const machineId = await registerMachine(seed.studioId, "Room 1 demo");
  await loginAsOwner(page, seed);

  let gateOpen = false;

  await test.step("1: a NEW treatment opens its create form and its machine panel", async () => {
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
        "create-mode journey did NOT run. Only the evidence-gating half above " +
        "executed. This run is not acceptance evidence for the journey.",
    });
    return;
  }

  test.info().annotations.push({
    type: "gate-open",
    description: "The full create-mode journey executed.",
  });

  let blockId = "";
  let secondBlock = "";
  let firstSubmission: string | null = null;
  let capturesAfterEdit = 0;
  let submissionsAfterEdit = new Set<string>();

  await test.step("2: BEFORE the block exists, the settings are COLLECTED for the same save", async () => {
    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });

    await expect(page.getByTestId("field-label-current")).toHaveText("Current", {
      timeout: T,
    });
    await expect(page.getByTestId("field-unit-current")).toHaveText("(µA)");

    await expect(page.getByTestId("machine-setting-draft")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("setting-draft-note")).toContainText(
      /saved together with the treatment area/i,
    );
    expect(
      await page.getByTestId("machine-reading-save").count(),
      "the collector must not offer a save of its own",
    ).toBe(0);
    expect(
      await page.getByTestId("machine-reading-entry").count(),
      "the RECORDING form belongs to a block that already exists",
    ).toBe(0);

    await page.getByTestId("reading-current").fill("99");
    await page.getByTestId("reading-duration").fill("111.1");
    await page.getByTestId("reading-energy_shown").fill("9.99");
    await noOverflow(page);
  });

  await test.step("2b: SWITCHING AWAY AND BACK discards what was typed", async () => {
    await page.getByTestId("machine-select").selectOption("");
    await expect(page.getByTestId("machine-setting-draft")).toHaveCount(0, {
      timeout: T,
    });

    await page.getByTestId("machine-select").selectOption(machineId);
    await expect(page.getByTestId("machine-setting-draft")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("reading-current")).toHaveValue("");

    await page.getByTestId("reading-current").fill("120");
    await page.getByTestId("reading-duration").fill("300.5");
    await page.getByTestId("reading-energy_shown").fill("1.25");
  });

  await test.step("3: saving the settings block creates it, and the panel becomes recordable", async () => {
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect
      .poll(
        async () => {
          blockId = await blockIdOf(sessionId);
          return blockId;
        },
        { timeout: T, message: "the create form saved no settings block" },
      )
      .not.toBe("");

    const firstCaps = await capturesFor(blockId);
    expect(
      firstCaps.length,
      "the area saved but its machine settings did not",
    ).toBeGreaterThan(0);
    expect(
      firstCaps[0]!.setup_submission_id,
      "an initial save must carry its submission",
    ).not.toBeNull();
    firstSubmission = firstCaps[0]!.setup_submission_id;

    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });
  });

  await test.step("4: TWO setting groups are entered and saved in ONE action", async () => {
    await page.getByTestId("setting-group-add").click({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible({ timeout: T });

    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("setting-group-g2-channel-2").click();

    for (const [group, current] of [
      ["g1", "120"],
      ["g2", "80"],
    ] as const) {
      await page.getByTestId(`reading-${group}-current`).fill(current);
      await page.getByTestId(`reading-${group}-duration`).fill("300.5");
      await page.getByTestId(`reading-${group}-energy_shown`).fill("1.25");
    }

    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });
    await noOverflow(page);
  });

  await test.step("5: the DATABASE holds TWO saves — the initial one, then the edit", async () => {
    const caps = await capturesFor(blockId);
    expect(caps, "initial save + the edit's two groups").toHaveLength(3);

    const submissions = [...new Set(caps.map((c) => c.setup_submission_id))];
    expect(
      submissions.every((s) => s !== null),
      "every capture must carry the save that produced it",
    ).toBe(true);
    expect(
      submissions.length,
      "the initial save and the edit are two distinct saves",
    ).toBe(2);

    const initial = caps.find((c) => c.revision === 1 && c.group_key === "g1")!;
    expect(initial.setup_submission_id).toBe(firstSubmission);
    expect(initial.channels, "step 2b selected no probe").toEqual([]);

    const initialReadings = (await readingsFor(blockId)).filter(
      (r) => r.group_key === initial.group_key,
    );
    const initialCurrent = initialReadings.find((r) => r.field_key === "current")!;
    expect(
      initialCurrent.value_numeric,
      "a draft typed before a machine switch was saved",
    ).toBe("120");

    capturesAfterEdit = caps.length;
    submissionsAfterEdit = new Set(
      caps.map((c) => c.setup_submission_id).filter((id): id is string => !!id),
    );

    const edit = caps.filter((c) => c.setup_submission_id !== firstSubmission);
    expect(edit).toHaveLength(2);
    expect(new Set(edit.map((c) => c.setup_submission_id)).size).toBe(1);
    const channels = edit.flatMap((c) => c.channels);
    expect(channels).toHaveLength(new Set(channels).size);

    const rows = await readingsFor(blockId);
    expect(rows).toHaveLength(9);
    const current = rows.filter((r) => r.field_key === "current");
    expect(current).toHaveLength(3);
    expect(current.every((r) => r.native_unit === "µA")).toBe(true);
    expect(current.every((r) => r.decimals === 0)).toBe(true);
    expect(current.map((r) => r.value_numeric).sort()).toEqual([
      "120",
      "120",
      "80",
    ]);
    expect(
      rows.find((r) => r.field_key === "energy_shown")!.observation_source,
    ).toBe("machine-displayed");
  });

  await test.step("6: RELOAD — the save survives and the machine is still remembered", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 demo", {
      timeout: T,
    });
    expect(await capturesFor(blockId)).toHaveLength(capturesAfterEdit);
  });

  await test.step("7: after the reload, a SECOND capture appends — it never edits", async () => {
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("machine-recorded-setups")).toBeVisible({
      timeout: T,
    });

    await expect(page.getByTestId("setting-group-g1")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible();
    await expect(page.getByTestId("reading-g1-current")).toHaveValue("");
    await expect(page.getByTestId("reading-g2-current")).toHaveValue("");
    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("reading-g1-current").fill("150");
    await page.getByTestId("reading-g1-duration").fill("280.0");
    await page.getByTestId("reading-g1-energy_shown").fill("1.40");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    const caps = await capturesFor(blockId);
    expect(caps.length).toBe(capturesAfterEdit + 1);
    const after = new Set(
      caps.map((c) => c.setup_submission_id).filter((id): id is string => !!id),
    );
    const added = [...after].filter((id) => !submissionsAfterEdit.has(id));
    expect(added, "a mid-treatment change is ONE new save").toHaveLength(1);
    for (const id of submissionsAfterEdit) {
      expect(after.has(id), `an earlier save vanished: ${id}`).toBe(true);
    }
    expect(after.has(firstSubmission!)).toBe(true);
  });

  await test.step("7b: TODAY'S OWN CAPTURES ARE NOT OFFERED BACK AS HISTORY", async () => {
    await expect(
      page.getByTestId("machine-prior-setup"),
      "today's own captures were offered back as Previous treatment",
    ).toHaveCount(0, { timeout: T });

    await expect(page.getByTestId("machine-recorded-setups")).toBeVisible({
      timeout: T,
    });
  });

  await test.step("8: NEXT VISIT — guidance shows the groups, as PREVIOUS values", async () => {
    const nextSession = await seedNextVisit(seed.studioId, clientId);
    await page.goto(`/clients/${clientId}/sessions/${nextSession}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(prior).toContainText(/Previous treatment/i);
    await expect(page.getByTestId("prior-setup-reference-note")).toContainText(
      /reference only/i,
    );
    await expect(page.getByTestId("prior-setup-when")).toBeVisible();

    const when = (await page.getByTestId("prior-setup-when").innerText()).trim();
    expect(when, `prior setup showed a time of day: ${when}`).not.toMatch(
      /\d{1,2}:\d{2}/,
    );

    const draft = page.getByTestId("machine-setting-draft");
    await expect(draft).toBeVisible({ timeout: T });
    await expect(draft.getByTestId("reading-current")).toHaveValue("");
    await expect(prior).toContainText("Channels 1");
    await expect(prior).toContainText("Channels 2");
    await expect(prior, "g1's LATEST value, not its first").toContainText("150");
    await expect(prior).toContainText("80");
    expect(
      (await prior.innerText()).includes("120"),
      "a superseded value must not be offered back as guidance",
    ).toBe(false);
    await expect(prior, "a real recorded unit must still print").toContainText(
      "150µA",
    );
    await expect(
      prior,
      "a provenance sentinel is not a unit and must never reach the screen",
    ).not.toContainText("device-display");
    await expect(prior).not.toContainText("none");
    await noOverflow(page);
  });

  await test.step("9: changing the SECOND group revises g2, not g1", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await page.getByTestId("machine-select").selectOption(machineId);
    await page.getByTestId("save-treatment-area").click({ timeout: T });

    await expect
      .poll(
        async () => {
          const rows = await sql<{ id: string }>(
            `select id from public.session_blocks
              where session_id = $1 and deleted_at is null and id <> $2
              order by sort_order desc limit 1`,
            [sessionId, blockId],
          );
          secondBlock = rows[0]?.id ?? "";
          return secondBlock;
        },
        { timeout: T, message: "the second treatment area was not created" },
      )
      .not.toBe("");

    await page.getByTestId(`edit-area-${secondBlock}`).click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    await page.getByTestId("setting-group-add").click({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible({ timeout: T });
    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("setting-group-g2-channel-2").click();
    for (const [group, current] of [
      ["g1", "101"],
      ["g2", "202"],
    ] as const) {
      await page.getByTestId(`reading-${group}-current`).fill(current);
      await page.getByTestId(`reading-${group}-duration`).fill("300.5");
      await page.getByTestId(`reading-${group}-energy_shown`).fill("1.25");
    }
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    await page.getByTestId("machine-reading-record-change").click({ timeout: T });

    await expect(page.getByTestId("setting-group-g1")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible();
    await expect(page.getByTestId("reading-g1-current")).toHaveValue("");
    await expect(page.getByTestId("reading-g2-current")).toHaveValue("");

    await page.getByTestId("setting-group-g2-channel-2").click();
    await page.getByTestId("reading-g2-current").fill("250");
    await page.getByTestId("reading-g2-duration").fill("280.0");
    await page.getByTestId("reading-g2-energy_shown").fill("1.40");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    const caps = await capturesFor(secondBlock);
    const byGroup = new Map<string, number[]>();
    for (const c of caps) {
      byGroup.set(c.group_key, [...(byGroup.get(c.group_key) ?? []), c.revision]);
    }
    expect(
      byGroup.get("g1"),
      "the untouched group gained a revision — the change was attributed to it",
    ).toEqual([1]);
    expect(byGroup.get("g2"), "the changed group did not gain a revision").toEqual([
      1, 2,
    ]);

    const rows = await readingsFor(secondBlock);
    const latest = new Map<string, string | null>();
    for (const c of caps) {
      if (c.revision !== Math.max(...(byGroup.get(c.group_key) ?? [1]))) continue;
      const v = rows.find(
        (r) => r.group_key === c.group_key && r.field_key === "current",
      );
      if (v) latest.set(c.group_key, v.value_numeric);
    }
    expect(latest.get("g1"), "g1 must still read its original value").toBe("101");
    const g2Values = rows
      .filter((r) => r.group_key === "g2" && r.field_key === "current")
      .map((r) => r.value_numeric)
      .sort();
    expect(g2Values).toEqual(["202", "250"]);
    await noOverflow(page);
  });

  await test.step("10: a RELOAD restores both groups, and the change lands on g2", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(`edit-area-${secondBlock}`).click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    await expect(page.getByTestId("setting-group-g1")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible();
    await expect(page.getByTestId("reading-g1-current")).toHaveValue("");
    await expect(page.getByTestId("reading-g2-current")).toHaveValue("");

    await page.getByTestId("setting-group-g2-channel-2").click();
    await page.getByTestId("reading-g2-current").fill("300");
    await page.getByTestId("reading-g2-duration").fill("260.0");
    await page.getByTestId("reading-g2-energy_shown").fill("1.55");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    const caps = await capturesFor(secondBlock);
    const byGroup = new Map<string, number[]>();
    for (const c of caps) {
      byGroup.set(c.group_key, [...(byGroup.get(c.group_key) ?? []), c.revision]);
    }
    expect(
      byGroup.get("g1"),
      "the untouched group gained a revision ACROSS A RELOAD — the identity was not restored",
    ).toEqual([1]);
    expect(byGroup.get("g2"), "the changed group did not gain a revision").toEqual([
      1, 2, 3,
    ]);
  });

  await test.step("10b: and the NEXT VISIT renders that revision, g2's not g1's", async () => {
    await sql(
      `update public.sessions
          set started_at = now() - interval '2 hours'
        where client_id = $1`,
      [clientId],
    );

    await page.goto(`/clients/${clientId}/sessions/new`);
    await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
    await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, {
      timeout: T,
    });
    const thirdVisit = page.url().split("/sessions/")[1]!.split(/[?#]/)[0]!;
    expect(
      thirdVisit,
      "the app created a session distinct from the one just charted",
    ).not.toBe(sessionId);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(prior).toContainText("Channels 1");
    await expect(prior).toContainText("Channels 2");
    await expect(prior, "g1's own value must survive a change made to g2").toContainText(
      "101",
    );
    await expect(prior, "g2's newest value is what guidance offers").toContainText("300");
    const g1Current = page.getByTestId("prior-setup-g1-current");
    const g2Current = page.getByTestId("prior-setup-g2-current");
    await expect(g1Current, "g1 must still read its own 101").toContainText("101");
    await expect(g2Current, "g2 must read the change just made").toContainText("300");
    await expect(
      g1Current,
      "the change was attributed to g1 as well — the identity was lost",
    ).not.toContainText("300");
    await expect(g2Current).not.toContainText("202");
    await expect(g2Current).not.toContainText("250");
    await noOverflow(page);
  });

  await test.step("11: a THIRD area, SAVE TWO GROUPS, RELOAD AND REOPEN — both groups survive (server-fresh snapshot; the in-session half is a component test)", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await page.getByTestId("machine-select").selectOption(machineId);
    await page.getByTestId("save-treatment-area").click({ timeout: T });

    let thirdBlock = "";
    await expect
      .poll(
        async () => {
          const rows = await sql<{ id: string }>(
            `select id from public.session_blocks
              where session_id = $1 and deleted_at is null
                and id <> $2 and id <> $3
              order by sort_order desc limit 1`,
            [sessionId, blockId, secondBlock],
          );
          thirdBlock = rows[0]?.id ?? "";
          return thirdBlock;
        },
        { timeout: T, message: "the third treatment area was not created" },
      )
      .not.toBe("");

    await page.getByTestId(`edit-area-${thirdBlock}`).click({ timeout: T });
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    await page.getByTestId("setting-group-add").click({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible({ timeout: T });
    await page.getByTestId("setting-group-g1-channel-1").click();
    await page.getByTestId("setting-group-g2-channel-2").click();
    for (const [group, current] of [
      ["g1", "111"],
      ["g2", "222"],
    ] as const) {
      await page.getByTestId(`reading-${group}-current`).fill(current);
      await page.getByTestId(`reading-${group}-duration`).fill("300.5");
      await page.getByTestId(`reading-${group}-energy_shown`).fill("1.25");
    }
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    await page.reload();
    await page.getByTestId(`edit-area-${thirdBlock}`).click({ timeout: T });
    await expect(page.getByTestId("machine-first-panel")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("machine-first-open")).toHaveCount(0);
    expect(await openMachinePanel(page)).toBe(true);
    await expect(page.getByTestId("machine-reading-entry")).toBeVisible({
      timeout: T,
    });

    await expect(page.getByTestId("setting-group-g1")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("setting-group-g2")).toBeVisible();
    await expect(page.getByTestId("reading-g1-current")).toHaveValue("");
    await expect(page.getByTestId("reading-g2-current")).toHaveValue("");

    await page.getByTestId("setting-group-g2-channel-2").click();
    await page.getByTestId("reading-g2-current").fill("250");
    await page.getByTestId("reading-g2-duration").fill("280.0");
    await page.getByTestId("reading-g2-energy_shown").fill("1.40");
    await page.getByTestId("machine-reading-save").click();
    await expect(page.getByTestId("machine-reading-saved")).toBeVisible({
      timeout: T,
    });

    const caps = await capturesFor(thirdBlock);
    const byGroup = new Map<string, number[]>();
    for (const c of caps) {
      byGroup.set(c.group_key, [...(byGroup.get(c.group_key) ?? []), c.revision]);
    }
    expect(
      byGroup.get("g1"),
      "the untouched group gained a revision across a machine switch",
    ).toEqual([1]);
    expect(byGroup.get("g2"), "the changed group did not gain a revision").toEqual([
      1, 2,
    ]);
  });

  await test.step("11b: and the NEXT VISIT renders g2's change, not g1's", async () => {
    await sql(
      `update public.sessions set started_at = now() - interval '2 hours'
        where client_id = $1`,
      [clientId],
    );
    await page.goto(`/clients/${clientId}/sessions/new`);
    await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
    await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, {
      timeout: T,
    });
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await openMachinePanel(page);

    const prior = page.getByTestId("machine-prior-setup");
    await expect(prior).toBeVisible({ timeout: T });
    await expect(
      page.getByTestId("prior-setup-g1-current"),
      "g1 must still read its own 111",
    ).toContainText("111");
    await expect(
      page.getByTestId("prior-setup-g2-current"),
      "g2 must read the change made after the switch",
    ).toContainText("250");
    await expect(
      page.getByTestId("prior-setup-g1-current"),
      "the change was attributed to g1 as well",
    ).not.toContainText("250");
    await noOverflow(page);
  });
});

const REFRESH_WATCH_KEY = "honeRefreshNoteSeen";
const isNative3gCase = (titlePath: string[]) => titlePath.some((part) => part.startsWith("native 3G"));
test.beforeEach(async ({ page }, info) => {
  if (!isNative3gCase(info.titlePath)) return;
  await page.addInitScript((key) => {
    const ids = ["machine-saved-refresh-note", "machine-access-refused", "machine-record-unavailable"];
    const check = () => {
      for (const id of ids) {
        if (document.querySelector(`[data-testid="${id}"]`)) {
          try { sessionStorage.setItem(key, id); } catch { /* storage unavailable: the in-memory flag below still holds */ }
          (window as unknown as Record<string, string>)[key] = id;
        }
      }
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
    check();
  }, REFRESH_WATCH_KEY);
});
test.afterEach(async ({ page }, info) => {
  if (!isNative3gCase(info.titlePath) || page.isClosed()) return;
  const seen = await page
    .evaluate((key) => (window as unknown as Record<string, string | undefined>)[key] ?? sessionStorage.getItem(key), REFRESH_WATCH_KEY)
    .catch(() => null);
  expect(seen, `RECURRENCE: the post-save refresh failed in this run (${seen}); a green run that showed this notice does not count`).toBeNull();
});

for (const suite of [
  { name: "native 3G durability", profiles: APILUS_3G_NATIVE_FIXTURES, choiceOnly: false },
  { name: "native 3G text durability", profiles: APILUS_3G_TEXT_FIXTURES, choiceOnly: true },
]) {
for (const device of [
  { name: "desktop", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, reloadInitial: false, blendOnly: false },
  { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reloadInitial: true, blendOnly: false },
  ...(suite.choiceOnly ? [
    { name: "desktop initial reload", viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, reloadInitial: true, blendOnly: true },
  ] : []),
]) {
  test.describe(`${suite.name} ${device.name}`, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    for (const profile of suite.profiles) for (const mode of profile.modes.filter((m) => (!suite.choiceOnly || m.fields.some((f) => f.valueKind === "choice")) && (!device.blendOnly || m.key === "blend"))) {
      test(`${profile.model} / ${mode.key}: save, retry, reload, history and next visit`, async ({ page }) => {
        test.skip(process.env.HONE_SYNTHETIC_MACHINE_PROFILE !== "1",
          "UNRUN native journey: existing synthetic server gate must explicitly be enabled; closed gate is not native acceptance.");
        const seed = await seedE2eStudio();
        const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
        const plan = planContractPublication([profile]);
        expect(plan.publish).toHaveLength(profile.modes.length);
        for (const contract of plan.publish) {
          await sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [
            contract.p_machine_profile_id, contract.p_machine_profile_version, contract.p_mode_key,
            contract.p_channels_max, contract.p_requires_installed_option, JSON.stringify(contract.p_fields),
          ]);
        }
        const machineId = randomUUID();
        await sql(`insert into public.studio_machines
          (id, studio_id, machine_profile_id, machine_profile_version, display_name)
          values ($1,$2,$3,$4,$5)`, [machineId, seed.studioId, profile.profileId, profile.version, profile.model]);
        const fields = modeFields(mode);
        const observations = fields.map(({ field, stageKey }, index) => ({
          stageKey, field,
          value: field.valueKind === "choice" ? field.choices![device.isMobile ? 1 : 0]
            : field.valueKind === "text" ? (device.isMobile ? " 003i " : "003i")
              : (index + 1 + 27 / 10 ** field.decimals).toFixed(field.decimals),
        }));
        const readStored = () => sql<{
          id: string; capture_id: string;
          stage_key: string | null; field_key: string; value_numeric: string | null; value_text?: string | null;
          native_unit: string; decimals: number; machine_profile_version: number;
          observation_source: string;
        }>(`select id,capture_id,stage_key,field_key,value_numeric::text as value_numeric,value_text,native_unit,
          decimals,machine_profile_version,observation_source from public.treatment_setup_readings
          where session_block_id=$1 order by stage_key nulls first,field_key,id`, [blockId]);
        let blockId = "";
        const lost = { arm: false, fired: 0, upstreamCompleted: false, retriesPerFetch: [] as number[] };
        await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async route => {
          if (route.request().method() !== "POST" || !lost.arm) {
            await route.continue();
            return;
          }
          lost.arm = false;
          lost.fired += 1;
          const response = await fetchUpstreamOnce(route, lost);
          expect(response.ok(), "the original server action did not complete successfully").toBe(true);
          lost.upstreamCompleted = true;
          await route.abort("failed");
        });
        const readIdentities = async () => (await sql<{
          blocks: string[]; submissions: string[]; captures: string[];
          readings: string[]; claims: string[];
        }>(`select
          array(select id::text from public.session_blocks where session_id=$1 order by id) as blocks,
          array(select s.id::text from public.treatment_setup_submissions s join public.session_blocks b on b.id=s.session_block_id where b.session_id=$1 order by s.id) as submissions,
          array(select c.id::text from public.treatment_setup_captures c join public.session_blocks b on b.id=c.session_block_id where b.session_id=$1 order by c.id) as captures,
          array(select r.id::text from public.treatment_setup_readings r join public.session_blocks b on b.id=r.session_block_id where b.session_id=$1 order by r.id) as readings,
          array(select id::text from public.treatment_area_create_claims where session_id=$1 order by id) as claims`, [sessionId]))[0]!;
        await loginAsOwner(page, seed);
        await openCreateForm(page, clientId, sessionId);
        expect(await openMachinePanel(page), "enabled native fixture missing from server catalogue").toBe(true);
        await page.getByTestId("machine-select").selectOption(machineId);
        await page.getByTestId(`machine-mode-${mode.key}`).click({ timeout: T });
        for (const held of ["blend", "omniblend", "multiblend", "thermolysis", "snap"].filter((key) => !profile.modes.some((m) => m.key === key))) {
          await expect(page.getByTestId(`machine-mode-${held}`)).toHaveCount(0);
        }
        for (const stage of mode.stages) await expect(page.getByTestId("machine-setting-draft")).toContainText(stage.nativeLabel);
        for (const { field, value } of observations) {
          await expect(page.getByTestId(`field-label-${field.key}`)).toHaveText(field.nativeLabel);
          const control = page.getByTestId(`reading-${field.key}`);
          if (!field.valueKind || field.valueKind === "number") {
            await expect(page.getByTestId(`field-unit-${field.key}`)).toHaveText(`(${field.unit})`);
            await expect(control).toHaveAttribute("step", String(10 ** -field.decimals));
          } else {
            await expect(page.getByTestId(`field-unit-${field.key}`)).toHaveCount(0);
          }
          if (field.valueKind === "choice") await control.selectOption(value);
          else await control.fill(value);
        }
        await noOverflow(page);
        lost.arm = true;
        await page.getByTestId("save-treatment-area").click({ timeout: T });
        await expect(page.getByRole("alert").filter({ hasText: /press save again/i })).toBeVisible({ timeout: T });
        expect(lost.fired).toBe(1);
        expect(lost.upstreamCompleted).toBe(true);
        await expect.poll(async () => (blockId = await blockIdOf(sessionId)), { timeout: T }).not.toBe("");
        await expect.poll(async () => (await readStored()).length, { timeout: T }).toBe(observations.length);
        const saved = await readStored();
        for (const { stageKey, field, value } of observations) {
          expect(saved.find((row) => row.stage_key === stageKey && row.field_key === field.key)).toMatchObject({
            ...(field.valueKind && field.valueKind !== "number" ? { value_numeric: null, value_text: value } : { value_numeric: value, value_text: null }), native_unit: field.unit, decimals: field.decimals,
            machine_profile_version: profile.version, observation_source: field.expectedSource,
          });
        }
        const captures = await capturesFor(blockId);
        expect(captures).toHaveLength(1);
        expect(captures[0].setup_submission_id).not.toBeNull();
        const identities = await readIdentities();
        expect(identities.blocks).toEqual([blockId]);
        expect(identities.submissions).toEqual([captures[0].setup_submission_id]);
        expect(identities.captures).toHaveLength(1);
        expect(identities.readings).toHaveLength(observations.length);
        expect(identities.claims).toHaveLength(1);

        const assertFrozenDraft = async (draft: typeof observations) => {
          await expect(page.getByTestId("setting-draft-frozen")).toBeVisible();
          for (const { field, value } of draft) {
            const control = page.getByTestId(`reading-${field.key}`);
            await expect(control).toBeDisabled();
            await expect(control).toHaveValue(value);
            await control.evaluate((el, replacement) => {
              const select = el instanceof HTMLSelectElement;
              const prototype = select ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, replacement);
              el.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
            }, field.valueKind === "choice" ? field.choices!.find(choice => choice !== value)!
              : field.valueKind === "text" ? "changed program" : "999");
          }
        };
        await assertFrozenDraft(observations);
        await noOverflow(page);
        if (device.reloadInitial) {
          const areaOp = () => new URL(page.url()).searchParams.get("area_op");
          await expect.poll(areaOp, { timeout: T }).not.toBeNull();
          const carried = areaOp();
          const claims = await sql<{ idempotency_key: string }>(
            "select idempotency_key from public.treatment_area_create_claims where id=$1", [identities.claims[0]],
          );
          expect(carried).toBe(claims[0].idempotency_key);
          await page.reload();
          expect(areaOp()).toBe(carried);
          await page.getByTestId("add-settings-block-cta").click({ timeout: T });
          await expect(page.getByTestId("initial-save-already-saved")).toHaveAttribute("data-block-id", blockId, { timeout: T });
          await expect.poll(areaOp, { timeout: T }).toBeNull();
          await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
          await page.getByTestId("initial-save-already-saved-close").click({ timeout: T });
        } else {
          await page.getByTestId("save-treatment-area").click({ timeout: T });
          await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
        }
        expect(lost.fired).toBe(1);
        expect(await readIdentities()).toEqual(identities);
        expect(await readStored()).toEqual(saved);
        expect(await capturesFor(blockId)).toEqual(captures);

        await page.reload();
        await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
        expect(await openMachinePanel(page)).toBe(true);
        const history = page.getByTestId("machine-recorded-setups");
        await expect(history).toBeVisible({ timeout: T });
        const historyRows = history.getByTestId("recorded-capture-g1-1").locator("li");
        await expect(historyRows).toHaveCount(observations.length);
        expect(await historyRows.locator(":scope > span:first-child").allTextContents())
          .toEqual(observations.map(({ field }) => field.nativeLabel));
        expect(await history.locator('[data-testid^="recorded-stage-g1-"]').allTextContents())
          .toEqual(mode.stages.map(stage => stage.nativeLabel));
        for (const [index, { field, value }] of observations.entries()) {
          await expect(history).toContainText(field.nativeLabel);
          if (field.unit !== "none") await expect(history).toContainText(field.unit);
          await expect(history).toContainText(value);
          const displayed = historyRows.nth(index).locator("span.font-medium");
          expect(await displayed.textContent()).toBe(value);
          if (field.valueKind && field.valueKind !== "number") await expect(displayed).toHaveCSS("white-space", "break-spaces");
          await expect(page.getByTestId(`reading-${field.key}`)).toHaveValue("");
        }
        expect(await readStored()).toEqual(saved);
        expect(await capturesFor(blockId)).toEqual(captures);
        expect(await readIdentities()).toEqual(identities);
        await noOverflow(page);

        const revised = observations.map(({ field, stageKey }, index) => ({
          field, stageKey,
          value: field.valueKind === "choice" ? field.choices!.find(choice => choice !== observations[index].value)!
            : field.valueKind === "text" ? " 004i "
              : (index + 2 + 27 / 10 ** field.decimals).toFixed(field.decimals),
        }));
        for (const { field, value } of revised) {
          const control = page.getByTestId(`reading-${field.key}`);
          if (field.valueKind === "choice") await control.selectOption(value);
          else await control.fill(value);
        }
        lost.upstreamCompleted = false;
        lost.arm = true;
        await page.getByTestId("machine-reading-save").click({ timeout: T });
        const revisionMessage = page.getByTestId("machine-reading-message");
        await expect(revisionMessage).toBeVisible({ timeout: T });
        await expect(revisionMessage).toHaveAttribute("role", "status");
        await expect(revisionMessage).toContainText(/press save again/i);
        expect(lost.fired).toBe(2);
        expect(lost.upstreamCompleted).toBe(true);
        await expect.poll(async () => (await capturesFor(blockId)).length, { timeout: T }).toBe(2);
        const revisedSaved = await readStored();
        const revisedCaptures = await capturesFor(blockId);
        const revisedIdentities = await readIdentities();
        expect(revisedIdentities.blocks).toEqual(identities.blocks);
        expect(revisedIdentities.claims).toEqual(identities.claims);
        expect(revisedIdentities.submissions).toHaveLength(2);
        expect(revisedIdentities.captures).toHaveLength(2);
        expect(revisedIdentities.readings).toHaveLength(2 * observations.length);
        expect(revisedCaptures[0]).toEqual(captures[0]);
        expect(revisedCaptures[1]).toMatchObject({ group_key: "g1", revision: 2 });
        expect(revisedCaptures[1].setup_submission_id).not.toBe(captures[0].setup_submission_id);
        expect(revisedCaptures[1].setup_submission_id).not.toBeNull();
        const originalIds = new Set(saved.map(row => row.id));
        expect(revisedSaved.filter(row => originalIds.has(row.id))).toEqual(saved);
        const newRows = revisedSaved.filter(row => !originalIds.has(row.id));
        expect(newRows).toHaveLength(revised.length);
        expect(new Set(newRows.map(row => row.capture_id)).size).toBe(1);
        expect(newRows[0].capture_id).not.toBe(saved[0].capture_id);
        for (const { stageKey, field, value } of revised) {
          expect(newRows.find(row => row.stage_key === stageKey && row.field_key === field.key)).toMatchObject({
            ...(field.valueKind && field.valueKind !== "number" ? { value_numeric: null, value_text: value } : { value_numeric: value, value_text: null }),
            native_unit: field.unit, decimals: field.decimals,
            machine_profile_version: profile.version, observation_source: field.expectedSource,
          });
        }
        await assertFrozenDraft(revised);
        await expect(page.getByTestId("machine-select")).toBeDisabled();
        const modeButtons = page.getByTestId("machine-mode-picker").getByRole("button");
        await expect(modeButtons).toHaveCount(profile.modes.length);
        expect(profile.modes.length, "native identity freeze must not be vacuous").toBeGreaterThan(1);
        for (const button of await modeButtons.all()) await expect(button).toBeDisabled();
        await noOverflow(page);
        await page.getByTestId("machine-reading-save").click({ timeout: T });
        await expect(page.getByTestId("machine-reading-saved")).toBeVisible({ timeout: T });
        expect(lost.fired).toBe(2);
        expect(lost.retriesPerFetch, "each armed upstream fetch is counted").toHaveLength(lost.fired);
        expect(lost.retriesPerFetch.every((n) => n === 0 || n === 1), "at most one upstream retry per fetch").toBe(true);
        expect(totalRetries(lost)).toBeLessThanOrEqual(1 * lost.fired);
        if (totalRetries(lost) > 0) {
          test.info().annotations.push({
            type: "upstream-econnreset-retry",
            description: `${totalRetries(lost)} driver-side ECONNRESET retried once (${lost.retriesPerFetch.join(",")})`,
          });
        }
        expect(await readIdentities()).toEqual(revisedIdentities);
        expect(await readStored()).toEqual(revisedSaved);
        expect(await capturesFor(blockId)).toEqual(revisedCaptures);

        await page.reload();
        await page.getByTestId(`edit-area-${blockId}`).click({ timeout: T });
        expect(await openMachinePanel(page)).toBe(true);
        for (const [revision, expected] of [[1, observations], [2, revised]] as const) {
          const capture = history.getByTestId(`recorded-capture-g1-${revision}`);
          const rows = capture.locator("li");
          await expect(rows).toHaveCount(expected.length);
          expect(await rows.locator(":scope > span:first-child").allTextContents()).toEqual(expected.map(({ field }) => field.nativeLabel));
          expect(await capture.locator('[data-testid^="recorded-stage-g1-"]').allTextContents()).toEqual(mode.stages.map(stage => stage.nativeLabel));
          for (const [index, { field, value }] of expected.entries()) {
            const displayed = rows.nth(index).locator("span.font-medium");
            expect(await displayed.textContent()).toBe(value);
            if (field.valueKind && field.valueKind !== "number") await expect(displayed).toHaveCSS("white-space", "break-spaces");
            await expect(page.getByTestId(`reading-${field.key}`)).toHaveValue("");
          }
        }
        expect(await readIdentities()).toEqual(revisedIdentities);
        expect(await readStored()).toEqual(revisedSaved);
        await noOverflow(page);

        await sql("update public.sessions set started_at=now()-interval '2 hours' where client_id=$1", [clientId]);
        await page.goto(`/clients/${clientId}/sessions/new`);
        await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
        await page.waitForURL(/\/clients\/[^/]+\/sessions\/[0-9a-f-]{36}/, { timeout: T });
        expect(page.url().split("/sessions/")[1]!.split(/[?#]/)[0]).not.toBe(sessionId);
        await page.getByTestId("add-settings-block-cta").click({ timeout: T });
        expect(await openMachinePanel(page)).toBe(true);
        await page.getByTestId("machine-select").selectOption(machineId);
        await page.getByTestId(`machine-mode-${mode.key}`).click({ timeout: T });
        const priorPanel = page.getByTestId("machine-prior-setup");
        await expect(priorPanel).toContainText(profile.model);
        expect(await priorPanel.locator("li > span:first-child").allTextContents())
          .toEqual(observations.map(({ field }) => field.nativeLabel));
        expect(await priorPanel.locator('[data-testid^="prior-setup-stage-"]').allTextContents())
          .toEqual(mode.stages.map(stage => stage.nativeLabel));
        for (const { stageKey, field, value } of revised) {
          const suffix = stageKey ? `${stageKey}-${field.key}` : field.key;
          const prior = page.getByTestId(`prior-setup-g1-${suffix}`);
          await expect(page.getByTestId(`reading-${field.key}`)).toHaveValue("");
          await expect(prior).toContainText(field.nativeLabel);
          await expect(prior).toContainText(value);
          const displayed = prior.locator("span.font-medium");
          expect(await displayed.textContent()).toBe(value);
          if (field.valueKind && field.valueKind !== "number") await expect(displayed).toHaveCSS("white-space", "break-spaces");
          if (field.unit !== "none") await expect(prior).toContainText(field.unit);
        }
        expect(await readStored()).toEqual(revisedSaved);
        expect(await capturesFor(blockId)).toEqual(revisedCaptures);
        expect(await readIdentities()).toEqual(revisedIdentities);
        await noOverflow(page);
      });
    }
  });
}

}

for (const profile of APILUS_3G_TEXT_FIXTURES) {
  test(`native 3G uncommitted recovery ${profile.model}: explicit whole-draft reconstruction`, async ({ page }) => {
    test.skip(process.env.HONE_SYNTHETIC_MACHINE_PROFILE !== "1",
      "UNRUN recovery: existing synthetic server gate must explicitly be enabled.");
    const mode = profile.modes.find((candidate) => candidate.key === "blend")!;
    expect(mode).toBeDefined();
    const seed = await seedE2eStudio();
    const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
    for (const contract of planContractPublication([profile]).publish) {
      await sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [
        contract.p_machine_profile_id, contract.p_machine_profile_version, contract.p_mode_key,
        contract.p_channels_max, contract.p_requires_installed_option, JSON.stringify(contract.p_fields),
      ]);
    }
    const machineId = randomUUID();
    await sql(`insert into public.studio_machines
      (id,studio_id,machine_profile_id,machine_profile_version,display_name)
      values ($1,$2,$3,$4,$5)`, [machineId, seed.studioId, profile.profileId, profile.version, profile.model]);
    const observations = modeFields(mode).map(({ field, stageKey }, index) => ({
      field, stageKey,
      value: field.valueKind === "choice" ? field.choices![0]
        : field.valueKind === "text" ? " 003i "
          : (index + 1 + 27 / 10 ** field.decimals).toFixed(field.decimals),
    }));
    const enterWholeDraft = async () => {
      await page.getByRole("button", { name: "Upper lip", exact: true }).click();
      await expect(page.getByTestId("area-row-Upper lip")).toBeVisible();
      expect(await openMachinePanel(page)).toBe(true);
      await page.getByTestId("machine-select").selectOption(machineId);
      await page.getByTestId(`machine-mode-${mode.key}`).click({ timeout: T });
      for (const { field, value } of observations) {
        const control = page.getByTestId(`reading-${field.key}`);
        if (field.valueKind === "choice") await control.selectOption(value);
        else await control.fill(value);
      }
      await page.getByLabel("Hairs treated", { exact: true }).fill("7");
      await page.getByLabel(/Minutes performed/).fill("5");
      await page.getByTestId("additional-notes").fill(`Synthetic ${profile.model}\nwhole-draft recovery`);
    };
    const counts = async () => (await sql<{ blocks: number; claims: number; captures: number; readings: number }>(`select
      (select count(*)::int from public.session_blocks where session_id=$1) as blocks,
      (select count(*)::int from public.treatment_area_create_claims where session_id=$1) as claims,
      (select count(*)::int from public.treatment_setup_captures c join public.session_blocks b on b.id=c.session_block_id where b.session_id=$1) as captures,
      (select count(*)::int from public.treatment_setup_readings r join public.session_blocks b on b.id=r.session_block_id where b.session_id=$1) as readings`, [sessionId]))[0]!;
    let phase: "idle" | "abort" | "resume" = "idle";
    let originalPayload: unknown;
    let intercepted = 0;
    await page.route(`**/clients/${clientId}/sessions/${sessionId}**`, async route => {
      if (route.request().method() !== "POST" || phase === "idle") {
        await route.continue();
        return;
      }
      const action = phase;
      phase = "idle";
      intercepted += 1;
      const payload: unknown = JSON.parse(route.request().postData()!);
      if (action === "abort") {
        originalPayload = payload;
        await route.abort("failed");
      } else {
        expect(payload).toEqual(originalPayload);
        await route.continue();
      }
    });
    await loginAsOwner(page, seed);
    await openCreateForm(page, clientId, sessionId);
    await enterWholeDraft();
    phase = "abort";
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByRole("alert").filter({ hasText: /press save again/i })).toBeVisible({ timeout: T });
    expect(intercepted).toBe(1);
    expect(originalPayload).toBeDefined();
    const key = new URL(page.url()).searchParams.get("area_op");
    expect(key).toBeTruthy();
    expect(JSON.stringify(originalPayload)).toContain(key!);
    for (const { field, value } of observations) {
      await expect(page.getByTestId(`reading-${field.key}`)).toBeDisabled();
      await expect(page.getByTestId(`reading-${field.key}`)).toHaveValue(value);
    }
    expect(await counts()).toEqual({ blocks: 0, claims: 0, captures: 0, readings: 0 });
    await page.reload();
    expect(new URL(page.url()).searchParams.get("area_op")).toBe(key);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await expect(page.getByTestId("initial-save-resume-choice")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
    await page.getByTestId("initial-save-resume-choice-resume").click();
    await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
    await enterWholeDraft();
    expect(new URL(page.url()).searchParams.get("area_op")).toBe(key);
    await expect(page.getByTestId("save-treatment-area")).toBeDisabled();
    await page.getByTestId("initial-save-resume-reconstructed").check();
    await expect(page.getByTestId("save-treatment-area")).toBeEnabled({ timeout: T });
    await noOverflow(page);
    phase = "resume";
    await page.getByTestId("save-treatment-area").click({ timeout: T });
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    expect(intercepted).toBe(2);
    expect(await counts()).toEqual({ blocks: 1, claims: 1, captures: 1, readings: observations.length });
    const blockId = await blockIdOf(sessionId);
    const stored = await sql<{ stage_key: string | null; field_key: string; value_numeric: string | null; value_text: string | null; machine_profile_version: number }>(
      `select stage_key,field_key,value_numeric::text,value_text,machine_profile_version
       from public.treatment_setup_readings where session_block_id=$1`, [blockId]);
    for (const { field, stageKey, value } of observations) {
      expect(stored.find(row => row.field_key === field.key && row.stage_key === stageKey)).toMatchObject({
        machine_profile_version: profile.version,
        ...((field.valueKind === "choice" || field.valueKind === "text")
          ? { value_numeric: null, value_text: value } : { value_numeric: value, value_text: null }),
      });
    }
    await page.reload();
    expect(await counts()).toEqual({ blocks: 1, claims: 1, captures: 1, readings: observations.length });
  });
}
