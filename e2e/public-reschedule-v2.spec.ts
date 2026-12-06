import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  getCancellationToken,
  getClientIdByEmail,
  getAppointmentsForClient,
  getStudioTimezone,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment } from "./helpers/flows";

async function bookAndTokenise(
  page: Page,
  seed: E2eSeed,
): Promise<{ appointmentId: string; token: string }> {
  await bookAppointment(page, seed);
  const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
  const appointments = await getAppointmentsForClient(seed.studioId, clientId);
  const confirmed = appointments.filter((a) => a.status === "confirmed");
  expect(confirmed.length).toBe(1);
  const token = (await getCancellationToken(seed.studioId, confirmed[0].id))!;
  expect(token).toBeTruthy();
  return { appointmentId: confirmed[0].id, token };
}

function slotButtons(page: Page) {
  return page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
}

async function openReschedule(page: Page, token: string) {
  await page.goto(`/reschedule/${token}`);
  await expect(
    page.getByRole("heading", { name: "Reschedule appointment" }),
  ).toBeVisible();
}

async function pickAnyOfferedSlot(page: Page): Promise<string> {
  const dateInput = page.locator('input[type="date"]');
  const startDate = await dateInput.inputValue();
  const skipTo = new Date(`${startDate}T12:00:00Z`);
  skipTo.setUTCDate(skipTo.getUTCDate() + 2);
  await dateInput.fill(skipTo.toISOString().slice(0, 10));

  for (let i = 0; i < 8; i += 1) {
    await expect(page.getByText(/Loading slots…/)).toHaveCount(0, { timeout: 15_000 });
    const count = await slotButtons(page).count();
    if (count > 0) {
      const label = (await slotButtons(page).first().innerText()).trim();
      await slotButtons(page).first().click();
      return label;
    }
    const input = page.locator('input[type="date"]');
    const current = await input.inputValue();
    const next = new Date(`${current}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    await input.fill(next.toISOString().slice(0, 10));
  }
  throw new Error("no offered slot found within 8 days");
}

async function setStudioPolicy(studioId: string, cancellation: string | null) {
  await sql(`update public.studios set cancellation_policy_text = $2 where id = $1`, [
    studioId,
    cancellation,
  ]);
}

async function appointmentRow(id: string) {
  const rows = await sql<{
    id: string;
    status: string;
    duration_minutes: number;
    cancellation_kind: string | null;
    rescheduled_to_appointment_id: string | null;
    rescheduled_from_appointment_id: string | null;
  }>(
    `select id, status, duration_minutes, cancellation_kind,
            rescheduled_to_appointment_id, rescheduled_from_appointment_id
       from public.appointments where id = $1`,
    [id],
  );
  return rows[0];
}

async function successorOf(originalId: string) {
  const rows = await sql<{ id: string; status: string; duration_minutes: number }>(
    `select id, status, duration_minutes from public.appointments
      where rescheduled_from_appointment_id = $1`,
    [originalId],
  );
  return rows;
}

test.describe("public reschedule v2", () => {
  test("B1 successful reschedule writes the full boundary", async ({ page }) => {
    const seed = await seedE2eStudio();
    await setStudioPolicy(seed.studioId, "Cancel at least 24 hours ahead.");
    const { appointmentId, token } = await bookAndTokenise(page, seed);
    const before = await appointmentRow(appointmentId);

    const b1ClientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    await sql(`update public.clients set email = $2 where id = $1`, [
      b1ClientId,
      `success+${b1ClientId}@harness.local`,
    ]);

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /confirm new time/i }).click();

    await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({ timeout: 20_000 });

    await expect(
      page.getByText(/confirmation email has been sent/i),
    ).toBeVisible();
    await expect(page.getByText(/couldn.t send the confirmation email/i)).toHaveCount(0);
    await expect(page.getByText(/on its way/i)).toHaveCount(0);
    const manage = page.getByRole("link", { name: /manage new appointment/i });
    await expect(manage).toBeVisible();
    const manageHref = await manage.getAttribute("href");
    expect(manageHref).toMatch(/\/manage\/.+/);

    const orig = await appointmentRow(appointmentId);
    expect(orig.status).toBe("cancelled");
    expect(orig.cancellation_kind).toBe("rescheduled");
    expect(orig.rescheduled_to_appointment_id).toBeTruthy();

    const successors = await successorOf(appointmentId);
    expect(successors).toHaveLength(1);
    const succ = successors[0];
    expect(succ.status).toBe("confirmed");
    expect(succ.duration_minutes).toBe(before.duration_minutes);
    expect(orig.rescheduled_to_appointment_id).toBe(succ.id);

    const origAudits = await sql<{ action: string }>(
      `select action from public.appointment_audit where appointment_id = $1 order by created_at`,
      [appointmentId],
    );
    expect(origAudits.map((a) => a.action)).toEqual(["created", "cancelled"]);
    const succAudits = await sql<{ action: string; source: string }>(
      `select action, details->>'source' as source from public.appointment_audit
        where appointment_id = $1`,
      [succ.id],
    );
    expect(succAudits).toHaveLength(1);
    expect(succAudits[0].action).toBe("created");
    expect(succAudits[0].source).toBe("reschedule_link");

    const acks = await sql<{ appointment_id: string; action: string }>(
      `select appointment_id, action from public.appointment_policy_acknowledgements
        where studio_id = $1`,
      [seed.studioId],
    );
    expect(acks).toHaveLength(1);
    expect(acks[0].appointment_id).toBe(appointmentId);
    expect(acks[0].action).toBe("reschedule");

    const send = await sql<{ attempts: number; sent_at: string | null }>(
      `select confirmation_send_attempts as attempts, confirmation_sent_at as sent_at
         from public.appointments where id = $1`,
      [succ.id],
    );
    expect(Number(send[0].attempts)).toBeGreaterThanOrEqual(1);
    expect(send[0].sent_at).not.toBeNull();

    const res = await sql<{ source_id: string }>(
      `select source_id from public.studio_calendar_reservations
        where source_kind = 'appointment' and studio_id = $1`,
      [seed.studioId],
    );
    expect(res.map((r) => r.source_id)).toEqual([succ.id]);

    await page.goto(manageHref!);
    await expect(page.getByText(/can.t be used right now/i)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /manage appointment/i }),
    ).toBeVisible();
  });

  test("B7 a provider REFUSAL after commit is reported truthfully, not as failure", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await setStudioPolicy(seed.studioId, "Cancel at least 24 hours ahead.");
    const { appointmentId, token } = await bookAndTokenise(page, seed);

    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    await sql(`update public.clients set email = $2 where id = $1`, [
      clientId,
      `reject+${clientId}@harness.local`,
    ]);

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /confirm new time/i }).click();

    await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByText(/couldn.t send the confirmation email/i),
    ).toBeVisible();
    await expect(page.getByText(/confirmation email has been sent/i)).toHaveCount(0);
    await expect(page.getByText(/on its way/i)).toHaveCount(0);

    const manage = page.getByRole("link", { name: /manage new appointment/i });
    await expect(manage).toBeVisible();

    const successors = await successorOf(appointmentId);
    expect(successors).toHaveLength(1);
    const succ = successors[0];
    expect(succ.status).toBe("confirmed");

    const send = await sql<{ attempts: number; sent_at: string | null }>(
      `select confirmation_send_attempts as attempts, confirmation_sent_at as sent_at
         from public.appointments where id = $1`,
      [succ.id],
    );
    expect(Number(send[0].attempts)).toBeGreaterThanOrEqual(1);
    expect(send[0].sent_at).toBeNull();
  });

  test("B11 confirmation emails DISABLED still yields a working management link", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { appointmentId, token } = await bookAndTokenise(page, seed);
    await sql(`update public.studios set send_confirmation_emails = false where id = $1`, [
      seed.studioId,
    ]);

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);
    await page.getByRole("button", { name: /confirm new time/i }).click();

    await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/on its way/i)).toHaveCount(0);
    await expect(page.getByText(/confirmation email has been sent/i)).toHaveCount(0);
    await expect(page.getByText(/couldn.t send the confirmation email/i)).toHaveCount(0);
    await expect(
      page.getByText(/Use the link below to manage your new appointment/i),
    ).toBeVisible();

    const manage = page.getByRole("link", { name: /manage new appointment/i });
    await expect(manage).toBeVisible();
    const href = await manage.getAttribute("href");

    const successors = await successorOf(appointmentId);
    expect(successors).toHaveLength(1);

    const send = await sql<{ attempts: number }>(
      `select confirmation_send_attempts as attempts from public.appointments where id = $1`,
      [successors[0].id],
    );
    expect(Number(send[0].attempts)).toBe(0);

    await page.goto(href!);
    await expect(page.getByText(/can.t be used right now/i)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /manage appointment/i }),
    ).toBeVisible();
  });

  test("B2 policy acknowledgement is required and blocks submission", async ({ page }) => {
    const seed = await seedE2eStudio();
    await setStudioPolicy(seed.studioId, "Cancel at least 24 hours ahead.");
    const { appointmentId, token } = await bookAndTokenise(page, seed);

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);

    const submit = page.getByRole("button", { name: /confirm new time/i });
    await expect(submit).toBeDisabled();

    expect((await appointmentRow(appointmentId)).status).toBe("confirmed");
    expect(await successorOf(appointmentId)).toHaveLength(0);
  });

  test("B3 a policy edited after render is refused, then succeeds after refresh", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await setStudioPolicy(seed.studioId, "POLICY VERSION A.");
    const { appointmentId, token } = await bookAndTokenise(page, seed);

    await openReschedule(page, token);
    await expect(page.getByText(/POLICY VERSION A\./)).toBeVisible();
    await pickAnyOfferedSlot(page);
    await page.getByRole("checkbox").check();

    await setStudioPolicy(seed.studioId, "POLICY VERSION B — MATERIALLY DIFFERENT.");

    await page.getByRole("button", { name: /confirm new time/i }).click();
    await expect(page.getByText(/policies changed/i)).toBeVisible({ timeout: 20_000 });

    expect((await appointmentRow(appointmentId)).status).toBe("confirmed");
    expect(await successorOf(appointmentId)).toHaveLength(0);
    const acks = await sql(
      `select 1 from public.appointment_policy_acknowledgements where studio_id = $1`,
      [seed.studioId],
    );
    expect(acks).toHaveLength(0);

    await openReschedule(page, token);
    await expect(page.getByText(/POLICY VERSION B/)).toBeVisible();
    await pickAnyOfferedSlot(page);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /confirm new time/i }).click();
    await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({ timeout: 20_000 });
    expect(await successorOf(appointmentId)).toHaveLength(1);
  });

  test("B4 rescheduling to the SAME time is refused as a no-op", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { appointmentId, token } = await bookAndTokenise(page, seed);
    const original = await sql<{ starts_at: string }>(
      `select starts_at from public.appointments where id = $1`,
      [appointmentId],
    );

    await openReschedule(page, token);

    const tz = await getStudioTimezone(seed.studioId);
    const label = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(original[0].starts_at));
    const localDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(original[0].starts_at));

    await page.locator('input[type="date"]').fill(localDate);
    await expect(page.getByText(/Loading slots…/)).toHaveCount(0, { timeout: 15_000 });

    const own = page.getByRole("button", { name: label, exact: true });
    await expect(own).toBeVisible();
    await own.click();
    await page.getByRole("button", { name: /confirm new time/i }).click();

    await expect(
      page.getByText(/already booked for/i),
    ).toBeVisible({ timeout: 20_000 });

    expect((await appointmentRow(appointmentId)).status).toBe("confirmed");
    expect(await successorOf(appointmentId)).toHaveLength(0);
  });

  test("B5 a slot taken after display is refused and the original survives", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { appointmentId, token } = await bookAndTokenise(page, seed);

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);

    const dateStr = await page.locator('input[type="date"]').inputValue();
    await sql(
      `insert into public.studio_calendar_reservations
         (studio_id, practitioner_id, resource_key, source_kind, source_id,
          starts_at, ends_at)
       values ($1, null, $1, 'timed_block', gen_random_uuid(),
               ($2::date)::timestamptz - interval '1 day',
               ($2::date)::timestamptz + interval '2 days')`,
      [seed.studioId, dateStr],
    );
    const blocked = await sql<{ n: string }>(
      `select count(*)::int n from public.studio_calendar_reservations
        where studio_id = $1 and source_kind = 'timed_block'`,
      [seed.studioId],
    );
    expect(Number(blocked[0].n)).toBe(1);

    await page.getByRole("button", { name: /confirm new time/i }).click();
    await expect(page.getByText(/no longer available|can't be used/i)).toBeVisible({
      timeout: 20_000,
    });

    expect((await appointmentRow(appointmentId)).status).toBe("confirmed");
    expect(await successorOf(appointmentId)).toHaveLength(0);
  });

  test("B6 a duplicate submit creates exactly one successor", async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    const seed = await seedE2eStudio();
    const { appointmentId, token } = await bookAndTokenise(pageA, seed);

    await openReschedule(pageA, token);
    await pickAnyOfferedSlot(pageA);
    await openReschedule(pageB, token);
    await pickAnyOfferedSlot(pageB);

    await Promise.all([
      pageA.getByRole("button", { name: /confirm new time/i }).click(),
      pageB.getByRole("button", { name: /confirm new time/i }).click(),
    ]);

    await pageA.waitForTimeout(3000);
    const successors = await successorOf(appointmentId);
    expect(successors).toHaveLength(1);

    const audits = await sql<{ n: string }>(
      `select count(*)::int n from public.appointment_audit
        where appointment_id = $1 and action = 'cancelled'`,
      [appointmentId],
    );
    expect(Number(audits[0].n)).toBe(1);

    await ctxA.close();
    await ctxB.close();
  });

  test("B9 the ORIGINAL duration survives a service-default change", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { appointmentId, token } = await bookAndTokenise(page, seed);
    const before = await appointmentRow(appointmentId);

    await sql(
      `update public.services set default_duration_minutes = $2 where studio_id = $1`,
      [seed.studioId, before.duration_minutes + 15],
    );

    await openReschedule(page, token);
    await pickAnyOfferedSlot(page);
    await page.getByRole("button", { name: /confirm new time/i }).click();
    await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({ timeout: 20_000 });

    const successors = await successorOf(appointmentId);
    expect(successors).toHaveLength(1);
    expect(successors[0].duration_minutes).toBe(before.duration_minutes);
  });
});
