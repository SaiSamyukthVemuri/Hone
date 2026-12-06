import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  seedE2eStudio,
  getOwnerPractitionerId,
  getStudioTimezone,
  seedFutureAppointmentAt,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

const PREVIOUS_AT = "2026-01-01T10:00:00Z";
const NEWER_EMPTY_AT = "2026-05-01T10:00:00Z";

const SESSION_NOTES =
  "Client arrived early and was very comfortable throughout.\n\nWe discussed spacing the next two visits further apart.\nShe wants to keep the same probe.";
const NEXT_VISIT_NOTE = "Start lower on the sideburn and check sensitivity";
const CAUTION_NOTE = "Sideburn reacted more than the cheek — go slowly";
const LONG_RESPONSE_NOTE = `${"Erythema persisted noticeably longer than usual across the whole area. ".repeat(4)}Fully resolved by the evening.`;
const PASS_ONE_NOTE = "First pass was slow going near the jawline.";
const PASS_TWO_NOTE = "Second pass:\nmuch faster once the area had warmed up.";
const CHIN_NOTE = "Chin needed a lower energy level than last time.";
const FOREIGN_MARKER = "FOREIGN-STUDIO-TREATMENT-NOTE";

type Fixture = {
  clientId: string;
  appointmentId: string;
  previousSessionId: string;
  newerEmptySessionId: string;
};

async function seedClient(seed: E2eSeed, label: string): Promise<string> {
  const clientId = randomUUID();
  const uniq = randomUUID().slice(0, 8);
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [
      clientId,
      seed.studioId,
      `Prep ${label} ${seed.runId}-${uniq}`,
      `e2e-prep-${label}-${seed.runId}-${uniq}@harness.local`,
    ],
  );
  return clientId;
}

async function appointmentFor(seed: E2eSeed, clientId: string): Promise<string> {
  const tz = await getStudioTimezone(seed.studioId);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  return seedFutureAppointmentAt(seed.studioId, ownerId, clientId, tz, "14:00");
}

async function seedReturningClient(seed: E2eSeed): Promise<Fixture> {
  const prac = await getOwnerPractitionerId(seed.studioId);
  const clientId = await seedClient(seed, "returning");
  const previousSessionId = randomUUID();
  const newerEmptySessionId = randomUUID();
  const blockId = randomUUID();
  const chinBlockId = randomUUID();

  await sql(
    `insert into public.sessions
       (id, studio_id, client_id, practitioner_id, modality, started_at,
        session_notes, next_session_note)
     values ($1,$2,$3,$4,'electrolysis',$5,$6,$7)`,
    [
      previousSessionId,
      seed.studioId,
      clientId,
      prac,
      PREVIOUS_AT,
      SESSION_NOTES,
      NEXT_VISIT_NOTE,
    ],
  );

  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, block_name, primary_area, side,
        mode, apilus_modality, energy_level, minutes_performed, machine_frequency,
        probe_label, probe_lot_number, probe_lot_confirmed,
        numbing_status, numbing_notes,
        tolerance_rating, reaction_type, reaction_notes,
        caution_for_next_session, caution_note)
     values ($1,$2,$3,1,'Main','Cheek',null,
             'blend','Picoblend',14,30,'13.56 MHz',
             'Ballet F3','LOT-A12',true,
             'used','Emla applied 30 minutes before',
             3,'mild_redness',$4,
             true,$5)`,
    [blockId, seed.studioId, previousSessionId, LONG_RESPONSE_NOTE, CAUTION_NOTE],
  );
  await sql(
    `insert into public.session_block_areas (session_block_id, area, laterality, display_order)
     values ($1,'Cheek','left',0), ($1,'Sideburn','right',1)`,
    [blockId],
  );
  await sql(
    `insert into public.electrolysis_entries
       (session_id, block_id, area, mode, hairs_treated,
        thermolysis_duration_seconds, thermolysis_intensity_percent,
        galvanic_ma, galvanic_duration_seconds, units_of_lye, pulse_count,
        comments, created_at)
     values ($1,$2,'Cheek','blend',40,0.733,40,1.2,8,30,1,$3,'2026-01-01T10:05:00Z'),
            ($1,$2,'Cheek','blend',25,0.9,45,1.2,8,30,1,$4,'2026-01-01T10:20:00Z')`,
    [previousSessionId, blockId, PASS_ONE_NOTE, PASS_TWO_NOTE],
  );

  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, side, mode,
        energy_level, minutes_performed, machine_frequency, probe_label, caution_note)
     values ($1,$2,$3,2,'Chin','center','thermo',9,12,'27.12 MHz','Ballet F2',$4)`,
    [chinBlockId, seed.studioId, previousSessionId, CHIN_NOTE],
  );
  await sql(
    `insert into public.session_block_areas (session_block_id, area, laterality, display_order)
     values ($1,'Chin','midline',0)`,
    [chinBlockId],
  );

  await sql(
    `insert into public.sessions
       (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis',$5)`,
    [newerEmptySessionId, seed.studioId, clientId, prac, NEWER_EMPTY_AT],
  );

  const appointmentId = await appointmentFor(seed, clientId);
  return { clientId, appointmentId, previousSessionId, newerEmptySessionId };
}

function prepCard(page: Page) {
  return page.getByTestId("appointment-prep-memory");
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const w = await page.evaluate(() => ({
    s: document.documentElement.scrollWidth,
    c: document.documentElement.clientWidth,
  }));
  expect(
    w.s,
    `${label}: no horizontal overflow (${w.s} vs ${w.c})`,
  ).toBeLessThanOrEqual(w.c + 1);
}

async function cardText(page: Page): Promise<string> {
  return (await prepCard(page).innerText()).replace(/\r\n/g, "\n");
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

test.describe("appointment prep memory — returning electrolysis client", () => {
  test("the appointment page shows the real prior treatment, complete, with full notes", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const fx = await seedReturningClient(seed);
    await loginAsOwner(page, seed);

    await page.goto(`/calendar/${fx.appointmentId}`);
    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });

    await test.step("the REAL treatment is selected, not the newer empty row", async () => {
      await expect(card.getByTestId("prep-full-chart-link")).toHaveAttribute(
        "href",
        `/clients/${fx.clientId}/sessions/${fx.previousSessionId}`,
      );
      const html = await card.innerHTML();
      expect(html).not.toContain(fx.newerEmptySessionId);
      await expect(card.getByTestId("prep-superseded")).toBeVisible();
    });

    await test.step("EVERY treated area is visible, with laterality", async () => {
      await expect(card.getByTestId("prep-areas")).toHaveText(
        "Left Cheek · Right Sideburn · Midline Chin",
      );
      const text = await cardText(page);
      expect(text).toContain("Right Sideburn");
      expect(text).toContain("Midline Chin");
      await expect(card.getByTestId("prep-outcome-area")).toHaveCount(2);
      await expect(card.getByTestId("prep-setup-area")).toHaveCount(2);
    });

    await test.step("the complete setup is readable WITHOUT entering Edit", async () => {
      const setup = card.getByTestId("prep-setup-area");
      const cheek = setup.first();
      await expect(cheek).toContainText("13.56 MHz");
      await expect(cheek).toContainText("Ballet F3 · Lot #LOT-A12 (confirmed)");
      await expect(cheek).toContainText("Blend");
      await expect(cheek).toContainText("EL 14");
      await expect(cheek).toContainText("30 UL");
      await expect(cheek).toContainText("1.2 mA");
      await expect(cheek).toContainText("0.733 seconds");
      await expect(cheek).toContainText("40%");
      const chin = setup.nth(1);
      await expect(chin).toContainText("27.12 MHz");
      await expect(chin).toContainText("Ballet F2");
      await expect(chin).not.toContainText("13.56 MHz");
      await expect(chin).toContainText("EL 9");
      await expect(chin).not.toContainText("mA");
      await expect(chin).not.toContainText("UL");
    });

    await test.step("outcomes are a SEPARATE section from setup", async () => {
      const outcome = card.getByTestId("prep-outcome-area").first();
      await expect(outcome).toContainText("30 min");
      await expect(outcome).toContainText("65 hairs");
      await expect(outcome).toContainText("2 passes");
      await expect(outcome).toContainText("Numbing used");
      await expect(outcome).toContainText("Mild redness");
      await expect(outcome).toContainText("Tolerance 3/5");
      await expect(outcome).not.toContainText("Ballet F3");
      await expect(outcome).not.toContainText("0.733 seconds");
      await expect(card.getByText("What happened")).toBeVisible();
      await expect(card.getByText("Setup used")).toBeVisible();
    });

    await test.step("the FULL narrative is readable on this page", async () => {
      const notes = card.getByTestId("prep-notes");
      await expect(notes).toBeVisible();
      const text = await cardText(page);
      expect(text).toContain(SESSION_NOTES.split("\n")[0]);
      expect(text).toContain("She wants to keep the same probe.");
      expect(text).toContain(NEXT_VISIT_NOTE);
      expect(text).toContain(CAUTION_NOTE);
      expect(text).toContain(CHIN_NOTE);
      expect(text).toContain(PASS_ONE_NOTE);
      expect(text).toContain("much faster once the area had warmed up.");
      expect(text).toContain("Emla applied 30 minutes before");
      expect(LONG_RESPONSE_NOTE.length).toBeGreaterThan(140);
      expect(text).toContain("Fully resolved by the evening.");
      expect(text).not.toContain("…");
    });

    await test.step("line breaks survive — the notes are not flattened", async () => {
      const text = await cardText(page);
      expect(text).toContain(
        "Client arrived early and was very comfortable throughout.\n",
      );
      expect(text).toContain("Second pass:\nmuch faster");
      const ws = await card
        .getByTestId("prep-note-item")
        .first()
        .evaluate((el) => getComputedStyle(el).whiteSpace);
      expect(["pre-wrap", "break-spaces"]).toContain(ws);
    });

    await test.step("no note is shown twice", async () => {
      const text = await cardText(page);
      for (const note of [
        NEXT_VISIT_NOTE,
        CAUTION_NOTE,
        CHIN_NOTE,
        PASS_ONE_NOTE,
        "Emla applied 30 minutes before",
        "Fully resolved by the evening.",
      ]) {
        expect(occurrences(text, note), `"${note}" must appear exactly once`).toBe(1);
      }
    });

    await test.step("nothing requires opening the prior chart or Edit", async () => {
      await expect(card.getByTestId("prep-full-chart-link")).toBeVisible();
      await expect(card.getByRole("button", { name: /edit/i })).toHaveCount(0);
      await expect(card.locator("form")).toHaveCount(0);
    });

    await test.step("no horizontal overflow at desktop width", async () => {
      await assertNoHorizontalOverflow(page, "appointment prep @desktop");
    });
  });

  test("a linked current session never becomes its own previous treatment", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const fx = await seedReturningClient(seed);
    const prac = await getOwnerPractitionerId(seed.studioId);
    await loginAsOwner(page, seed);

    const linkedId = randomUUID();
    const startsAt = (
      await sql<{ starts_at: string }>(
        `select starts_at from public.appointments where id = $1`,
        [fx.appointmentId],
      )
    )[0].starts_at;
    const linkedStart = new Date(
      new Date(startsAt).getTime() - 5 * 60_000,
    ).toISOString();
    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at, appointment_id)
       values ($1,$2,$3,$4,'electrolysis',$5,$6)`,
      [linkedId, seed.studioId, fx.clientId, prac, linkedStart, fx.appointmentId],
    );
    await sql(
      `insert into public.session_blocks
         (id, studio_id, session_id, sort_order, primary_area, minutes_performed, caution_note)
       values ($1,$2,$3,1,'Neck',15,'CURRENT-VISIT-MARKER')`,
      [randomUUID(), seed.studioId, linkedId],
    );

    await page.goto(`/calendar/${fx.appointmentId}`);
    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });

    await test.step("Last treatment still points at the EARLIER charted session", async () => {
      await expect(card.getByTestId("prep-full-chart-link")).toHaveAttribute(
        "href",
        `/clients/${fx.clientId}/sessions/${fx.previousSessionId}`,
      );
      const text = await cardText(page);
      expect(text).not.toContain("CURRENT-VISIT-MARKER");
      expect(text).not.toContain("Neck");
    });

    await test.step("the View-session affordance still points at the LINKED session", async () => {
      const section = page
        .locator("section")
        .filter({ hasText: "Session for this appointment" });
      await expect(section).toBeVisible({ timeout: T });
      await expect(
        section.locator(`a[href="/clients/${fx.clientId}/sessions/${linkedId}"]`),
      ).toBeVisible();
    });
  });

  test("a laser-only prior treatment is described truthfully, with its notes", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const prac = await getOwnerPractitionerId(seed.studioId);
    const clientId = await seedClient(seed, "laser");
    const laserId = randomUUID();

    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at,
          session_notes, next_session_note)
       values ($1,$2,$3,$4,'laser',$5,'Full-face laser pass, no adverse response.','Reduce fluence next time')`,
      [laserId, seed.studioId, clientId, prac, PREVIOUS_AT],
    );
    await sql(
      `insert into public.laser_entries (session_id, zone, observation_notes)
       values ($1,'Chin','Zone cleared well.\nSlight warmth only.')`,
      [laserId],
    );
    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at)
       values ($1,$2,$3,$4,'electrolysis',$5)`,
      [randomUUID(), seed.studioId, clientId, prac, NEWER_EMPTY_AT],
    );
    const appointmentId = await appointmentFor(seed, clientId);

    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);
    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });

    await expect(card.getByTestId("prep-no-blocks")).toContainText(
      "charted as laser passes",
    );
    await expect(card.getByTestId("prep-setup-area")).toHaveCount(0);
    await expect(card.getByTestId("prep-outcome-area")).toHaveCount(0);
    const text = await cardText(page);
    expect(text).not.toContain("Area not recorded");
    expect(text).not.toContain("Setup not recorded");
    await expect(card.getByTestId("prep-full-chart-link")).toHaveAttribute(
      "href",
      `/clients/${clientId}/sessions/${laserId}`,
    );
    expect(text).toContain("Full-face laser pass, no adverse response.");
    expect(text).toContain("Reduce fluence next time");
    expect(text).toContain("Zone cleared well.");
    expect(text).toContain("Slight warmth only.");
  });

  test("a legacy entry-only prior treatment is described truthfully, with its notes", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const prac = await getOwnerPractitionerId(seed.studioId);
    const clientId = await seedClient(seed, "legacy");
    const legacyId = randomUUID();

    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at, session_notes)
       values ($1,$2,$3,$4,'electrolysis',$5,'Charted before settings blocks existed.')`,
      [legacyId, seed.studioId, clientId, prac, PREVIOUS_AT],
    );
    await sql(
      `insert into public.electrolysis_entries
         (session_id, area, mode, hairs_treated, comments, created_at)
       values ($1,'Chin','thermo',18,'Legacy pass note.','2026-01-01T10:05:00Z')`,
      [legacyId],
    );
    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at)
       values ($1,$2,$3,$4,'electrolysis',$5)`,
      [randomUUID(), seed.studioId, clientId, prac, NEWER_EMPTY_AT],
    );
    const appointmentId = await appointmentFor(seed, clientId);

    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);
    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });

    await expect(card.getByTestId("prep-no-blocks")).toContainText(
      "legacy treatment entries",
    );
    const text = await cardText(page);
    expect(text).not.toContain("Area not recorded");
    expect(text).not.toContain("Setup not recorded");
    expect(text).toContain("Charted before settings blocks existed.");
  });

  test("a first-visit client sees no misleading previous-treatment card", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const clientId = await seedClient(seed, "first");
    const appointmentId = await appointmentFor(seed, clientId);

    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);

    await expect(page.getByTestId("appointment-prep-empty")).toBeVisible({
      timeout: T,
    });
    await expect(page.getByTestId("appointment-prep-memory")).toHaveCount(0);
    await expect(
      page.getByText("No previous treatment charted for this client."),
    ).toBeVisible();
    await expect(page.getByText("Session for this appointment")).toBeVisible();
    await assertNoHorizontalOverflow(page, "first visit @desktop");
  });

  test("the notes section is never silently absent", async ({ page }) => {
    const seed = await seedE2eStudio();
    const prac = await getOwnerPractitionerId(seed.studioId);
    const clientId = await seedClient(seed, "nonotes");
    const sessionId = randomUUID();

    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at)
       values ($1,$2,$3,$4,'electrolysis',$5)`,
      [sessionId, seed.studioId, clientId, prac, PREVIOUS_AT],
    );
    await sql(
      `insert into public.session_blocks
         (id, studio_id, session_id, sort_order, primary_area, side, mode, minutes_performed)
       values ($1,$2,$3,1,'Chin','center','thermo',10)`,
      [randomUUID(), seed.studioId, sessionId],
    );
    const appointmentId = await appointmentFor(seed, clientId);

    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);
    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });

    await expect(card.getByTestId("prep-notes")).toBeVisible();
    await expect(card.getByTestId("prep-notes-empty")).toHaveText(
      "No notes recorded at the last session.",
    );
  });

  test("no foreign-studio treatment text appears in the rendered markup", async ({ page }) => {
    const seedA = await seedE2eStudio();
    const seedB = await seedE2eStudio();
    const fx = await seedReturningClient(seedA);

    const pracB = await getOwnerPractitionerId(seedB.studioId);
    const clientB = await seedClient(seedB, "foreign");
    const sessionB = randomUUID();
    await sql(
      `insert into public.sessions
         (id, studio_id, client_id, practitioner_id, modality, started_at, session_notes)
       values ($1,$2,$3,$4,'electrolysis',$5,$6)`,
      [
        sessionB,
        seedB.studioId,
        clientB,
        pracB,
        NEWER_EMPTY_AT,
        FOREIGN_MARKER,
      ],
    );
    await sql(
      `insert into public.session_blocks
         (id, studio_id, session_id, sort_order, primary_area, minutes_performed, caution_note)
       values ($1,$2,$3,1,'Cheek',44,$4)`,
      [randomUUID(), seedB.studioId, sessionB, FOREIGN_MARKER],
    );

    await loginAsOwner(page, seedA);
    await page.goto(`/calendar/${fx.appointmentId}`);
    await expect(prepCard(page)).toBeVisible({ timeout: T });

    const markup = await page.locator("body").innerHTML();
    expect(markup).not.toContain(FOREIGN_MARKER);
    expect(markup).not.toContain(sessionB);
    expect(markup).not.toContain(clientB);
    expect(markup).toContain(fx.previousSessionId);
  });
});

test.describe("appointment prep memory — 390px phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("everything is readable at phone width with no sideways scroll", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const fx = await seedReturningClient(seed);
    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${fx.appointmentId}`);

    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });
    await assertNoHorizontalOverflow(page, "appointment prep @390");

    await expect(card.getByTestId("prep-areas")).toHaveText(
      "Left Cheek · Right Sideburn · Midline Chin",
    );
    const text = await cardText(page);
    expect(text).toContain(NEXT_VISIT_NOTE);
    expect(text).toContain(CAUTION_NOTE);
    await expect(card.getByTestId("prep-setup-area").first()).toBeVisible();
    await expect(card.getByTestId("prep-setup-area").first()).toContainText(
      "Lot #LOT-A12",
    );

    await test.step("the setup disclosure still collapses, and re-expands", async () => {
      const summary = card.getByText("Setup used");
      await summary.click();
      await expect(card.getByTestId("prep-setup-area").first()).toBeHidden();
      await summary.click();
      await expect(card.getByTestId("prep-setup-area").first()).toBeVisible();
      await assertNoHorizontalOverflow(page, "appointment prep @390 after toggle");
    });

    await test.step("a very long note wraps instead of scrolling the page", async () => {
      expect(text).toContain("Fully resolved by the evening.");
      await assertNoHorizontalOverflow(page, "long note @390");
    });
  });
});

test.describe("appointment prep memory — iPad 820px, Chloe's device", () => {
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });

  test("the complete memory reads without navigation on the iPad", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const fx = await seedReturningClient(seed);
    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${fx.appointmentId}`);

    const card = prepCard(page);
    await expect(card).toBeVisible({ timeout: T });
    await assertNoHorizontalOverflow(page, "appointment prep @820");

    await expect(card.getByTestId("prep-outcome-area")).toHaveCount(2);
    await expect(card.getByTestId("prep-setup-area")).toHaveCount(2);

    const text = await cardText(page);
    expect(text).toContain("Ballet F3 · Lot #LOT-A12 (confirmed)");
    expect(text).toContain("65 hairs");
    expect(text).toContain(SESSION_NOTES.split("\n")[0]);
    expect(text).toContain("Fully resolved by the evening.");
    expect(text).toContain(PASS_TWO_NOTE.split("\n")[1]);
    expect(text).not.toContain("…");

    const box = await card.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(821);
  });
});
