import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { listMessageIds } from "./helpers/mail";
import { openVisit } from "./helpers/today-row";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eClient, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const T = 20_000;

type Fixture = { seed: E2eSeed; apptId: string; clientId: string; clientEmail: string; svc15: string; svc30: string; day: string };

async function setUp(page: Page): Promise<Fixture> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const clientEmail = `edit-client-${seed.runId}@harness.local`;
  await sql("update public.clients set email = $2 where id = $1", [clientId, clientEmail]);
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  const base = await getE2eServiceId(seed.studioId);
  const [{ id: svc15 }] = await sql<{ id: string }>(
    `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active)
     values ($1, 'Electrolysis 15 min', 15, 3000, true) returning id`,
    [seed.studioId],
  );
  const [{ id: svc30 }] = await sql<{ id: string }>(
    `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active)
     values ($1, 'Electrolysis 30 min', 30, 5000, true) returning id`,
    [seed.studioId],
  );
  for (const s of [svc15, svc30]) {
    await sql(
      `insert into public.service_practitioners (studio_id, service_id, practitioner_id)
       select $1, $2, $3 where not exists (select 1 from public.service_practitioners where service_id = $2 and practitioner_id = $3)`,
      [seed.studioId, s, practitionerId],
    );
  }
  void base;
  const [{ id: apptId, day }] = await sql<{ id: string; day: string }>(
    `with slot as (select ((now() at time zone timezone)::date + 1 + time '13:00') at time zone timezone as starts,
                          ((now() at time zone timezone)::date + 1)::text as day
                     from public.studios where id = $1)
     insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status, notes)
     select $1, $2, $3, $4, starts, starts + interval '15 minutes', starts + interval '15 minutes', 15, 0, 'confirmed', 'Bring water' from slot
     returning id, (select day from slot)`,
    [seed.studioId, practitionerId, clientId, svc15],
  );
  await loginAsOwner(page, seed);
  return { seed, apptId, clientId, clientEmail, svc15, svc30, day };
}

const row = async (id: string) =>
  (
    await sql<{ s: string; e: string; d: number; service_id: string; status: string; notes: string | null }>(
      "select to_char(starts_at at time zone (select timezone from public.studios s where s.id = a.studio_id), 'HH24:MI') s, to_char(ends_at at time zone (select timezone from public.studios s where s.id = a.studio_id), 'HH24:MI') e, duration_minutes d, service_id, status, notes from public.appointments a where id = $1",
      [id],
    )
  )[0];
const editedAudits = async (id: string) =>
  (await sql<{ n: string }>("select count(*)::text n from public.appointment_audit where appointment_id = $1 and action = 'edited'", [id]))[0].n;
const appointmentsForClient = async (clientId: string) =>
  (await sql<{ n: string }>("select count(*)::text n from public.appointments where client_id = $1", [clientId]))[0].n;

async function changeTo30(page: Page, price: "shown" | "hidden" = "shown") {
  const dialog = page.getByRole("dialog", { name: "Edit appointment" });
  await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });
  await dialog.getByTestId("edit-service").selectOption({ label: "Electrolysis 30 min" });
  await expect(dialog.getByTestId("edit-summary-length")).toHaveText("30 min");
  await expect(dialog.getByTestId("edit-summary-time")).toHaveText("1:00 PM to 1:30 PM");
  if (price === "shown") await expect(dialog.getByTestId("edit-summary-price")).toHaveText("$50.00");
  else {
    await expect(dialog.getByTestId("edit-summary-price")).toHaveCount(0);
    await expect(dialog).not.toContainText("$");
  }
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toHaveCount(0, { timeout: T });
}

async function expectExtendedInPlace(f: Fixture) {
  await expect.poll(async () => (await row(f.apptId)).d, { timeout: T }).toBe(30);
  const r = await row(f.apptId);
  expect(r).toMatchObject({ s: "13:00", e: "13:30", service_id: f.svc30, status: "confirmed", notes: "Bring water" });
  expect(await appointmentsForClient(f.clientId), "the same appointment, no cancel and rebook").toBe("1");
  expect(await editedAudits(f.apptId)).toBe("1");
}

test("appointment details: a 15-minute visit becomes 30 minutes in place, and the client gets no cancel or rebook email", async ({ page }) => {
  const f = await setUp(page);
  const mailBefore = await listMessageIds(f.clientEmail);
  await page.goto(`/calendar/${f.apptId}`);
  await page.getByRole("button", { name: "Edit appointment" }).click();
  await changeTo30(page);
  await expectExtendedInPlace(f);
  await page.waitForTimeout(1_500);
  expect(await listMessageIds(f.clientEmail), "the studio notice is off by default, so nothing was sent").toEqual(mailBefore);
});

test("dashboard: Edit opens the same form from the day's visit row", async ({ page }) => {
  const f = await setUp(page);
  await page.goto(`/dashboard?day=${f.day}`);
  const visit = page.locator(`#appointment-${f.apptId}`);
  await openVisit(visit);
  await visit.getByRole("group", { name: "Visit links" }).getByRole("button", { name: "Edit" }).click();
  await changeTo30(page, "hidden");
  await expectExtendedInPlace(f);
});

test("calendar: Edit appointment from the day view, and a second editor sees a clear conflict", async ({ page, browser }) => {
  const f = await setUp(page);
  await page.goto(`/calendar?view=day&day=${f.day}`);
  const clientName = (await sql<{ name: string }>("select name from public.clients where id = $1", [f.clientId]))[0].name;
  await page.getByText(clientName).first().click();
  const preview = page.getByRole("dialog", { name: "Appointment preview" });
  await expect.poll(async () => ((await preview.count()) > 0 ? "preview" : page.url().includes(`/calendar/${f.apptId}`) ? "page" : "none"), { timeout: T }).not.toBe("none");
  await page.getByRole("button", { name: "Edit appointment" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Edit appointment" });
  await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });

  const other = await browser.newContext();
  const page2 = await other.newPage();
  await loginAsOwner(page2, f.seed);
  await page2.goto(`/calendar/${f.apptId}`);
  await page2.getByRole("button", { name: "Edit appointment" }).click();
  const d2 = page2.getByRole("dialog", { name: "Edit appointment" });
  await expect(d2.getByTestId("edit-notes")).toBeVisible({ timeout: T });
  await d2.getByTestId("edit-notes").fill("Changed by the second editor");
  await d2.getByRole("button", { name: "Save changes" }).click();
  await expect(d2).toHaveCount(0, { timeout: T });
  await other.close();

  await dialog.getByTestId("edit-service").selectOption({ label: "Electrolysis 30 min" });
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByTestId("edit-error")).toContainText("Someone else changed this appointment", { timeout: T });
  expect((await row(f.apptId)).d, "the second save did not overwrite the first").toBe(15);
  await dialog.getByRole("button", { name: "Load the latest details" }).click();
  await expect(dialog.getByTestId("edit-notes")).toHaveValue("Changed by the second editor", { timeout: T });
  await changeTo30(page);
  await expect.poll(async () => (await row(f.apptId)).d, { timeout: T }).toBe(30);
  expect((await row(f.apptId)).notes).toBe("Changed by the second editor");
});

test("owner: an edit that only breaks the studio's gap offers 'Book without the required gap anyway', and confirming it saves", async ({ page }) => {
  const f = await setUp(page);
  const { clientId: neighbourClient } = await seedE2eClient(f.seed);
  const [{ id: neighbourId }] = await sql<{ id: string }>(
    `with slot as (select ((now() at time zone timezone)::date + 1 + time '13:35') at time zone timezone as starts from public.studios where id = $1)
     insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
     select $1, $2, $3, $4, starts, starts + interval '15 minutes', starts + interval '15 minutes', 15, 0, 'confirmed' from slot
     returning id`,
    [f.seed.studioId, await getOwnerPractitionerId(f.seed.studioId), neighbourClient, f.svc15],
  );
  await sql("update public.studios set buffer_minutes = 15 where id = $1", [f.seed.studioId]);

  await page.goto(`/calendar/${f.apptId}`);
  await page.getByRole("button", { name: "Edit appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit appointment" });
  await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });
  await dialog.getByTestId("edit-service").selectOption({ label: "Electrolysis 30 min" });
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByTestId("edit-error")).toContainText("less than the studio's usual gap", { timeout: T });
  const override = dialog.getByLabel("Book without the required gap anyway");
  await expect(override).toBeVisible();
  await expect(dialog.getByText("Book outside working hours anyway")).toHaveCount(0);
  expect((await row(f.apptId)).d, "nothing saved before the owner confirms").toBe(15);

  await override.check();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toHaveCount(0, { timeout: T });
  await expectExtendedInPlace(f);
  expect(await row(neighbourId)).toMatchObject({ s: "13:35", e: "13:50", status: "confirmed" });
});

for (const [label, width, height] of [["desktop", 1440, 900], ["tablet", 810, 1080], ["phone", 390, 844]] as const) {
  test(`the edit form fits a ${label} screen without sideways scroll`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const f = await setUp(page);
    await page.goto(`/calendar/${f.apptId}`);
    await page.getByRole("button", { name: "Edit appointment" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit appointment" });
    await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`edit-appointment-${width}.png`) });
  });
}
