import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  getCancellationToken,
  getClientIdByEmail,
  getAppointmentsForClient,
  sql,
} from "./helpers/seed";
import { bookAppointment } from "./helpers/flows";
import { expectNotStarted, holdScripts, started } from "./helpers/slow-scripts";
async function setPolicy(studioId: string, cancelText: string | null) {
  await sql(
    `update public.studios set cancellation_policy_text = $2 where id = $1`,
    [studioId, cancelText],
  );
}
async function apptState(appointmentId: string) {
  const rows = await sql<{ status: string; cancelled_at: string | null }>(
    `select status, cancelled_at::text from public.appointments where id = $1`,
    [appointmentId],
  );
  return rows[0];
}
async function counts(appointmentId: string) {
  const rows = await sql<{ audits: number; acks: number }>(
    `select
       (select count(*)::int from public.appointment_audit
         where appointment_id = $1 and action = 'cancelled') as audits,
       (select count(*)::int from public.appointment_policy_acknowledgements
         where appointment_id = $1) as acks`,
    [appointmentId],
  );
  return rows[0];
}
const POLICY_A = "E2E policy A: cancel at least 24 hours ahead.";
const POLICY_B = "E2E policy B: cancel at least 48 hours ahead.";
test.describe("public cancellation — a policy edited mid-flight fails closed", () => {
  test("changed policy is refused, re-presented, and requires a second consent", async ({
    page,
  }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    await setPolicy(seed.studioId, POLICY_A);
    await bookAppointment(page, seed);
    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appointments.length).toBe(1);
    const appointmentId = appointments[0].id;
    const token = await getCancellationToken(seed.studioId, appointmentId);
    expect(token).toBeTruthy();
    await page.goto(`/cancel/${token}`);
    await expect(page.getByText(POLICY_A)).toBeVisible();
    const ack = page.getByRole("checkbox", { name: /policy|policies|acknowledge/i });
    await expect(ack).not.toBeChecked();
    await setPolicy(seed.studioId, POLICY_B);
    await ack.check();
    await expect(ack).toBeChecked();
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(
      page.getByText(/policies changed while you were on this page/i),
    ).toBeVisible({ timeout: 15_000 });
    const mid = await apptState(appointmentId);
    expect(mid.status).toBe("confirmed");
    expect(mid.cancelled_at).toBeNull();
    const midCounts = await counts(appointmentId);
    expect(midCounts.audits).toBe(0);
    expect(midCounts.acks).toBe(0);
    await expect(page.getByText(POLICY_B)).toBeVisible({ timeout: 15_000 });
    await expect(ack).not.toBeChecked();
    await ack.check();
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(page.getByText(/cancelled/i).first()).toBeVisible({ timeout: 15_000 });
    const after = await apptState(appointmentId);
    expect(after.status).toBe("cancelled");
    const afterCounts = await counts(appointmentId);
    expect(afterCounts.audits).toBe(1);
    expect(afterCounts.acks).toBe(1);
    const ackRow = (
      await sql<{ snapshot: string }>(
        `select cancellation_policy_text_snapshot as snapshot
           from public.appointment_policy_acknowledgements
          where appointment_id = $1`,
        [appointmentId],
      )
    )[0];
    expect(ackRow.snapshot).toBe(POLICY_B);
  });
  test("NONE -> policy added after render is refused, then re-presented with a checkbox", async ({
    page,
  }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    await setPolicy(seed.studioId, null);
    await bookAppointment(page, seed);
    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    const appointmentId = appointments[0].id;
    const token = await getCancellationToken(seed.studioId, appointmentId);
    await page.goto(`/cancel/${token}`);
    await expect(page.getByRole("button", { name: /cancel appointment/i })).toBeVisible();
    await expect(page.getByText(POLICY_B)).toHaveCount(0);
    const ack = page.getByRole("checkbox", { name: /policy|policies|acknowledge/i });
    await expect(ack).toHaveCount(0);
    await setPolicy(seed.studioId, POLICY_B);
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(
      page.getByText(/policies changed while you were on this page/i),
    ).toBeVisible({ timeout: 15_000 });
    const mid = await apptState(appointmentId);
    expect(mid.status).toBe("confirmed");
    const midCounts = await counts(appointmentId);
    expect(midCounts.audits).toBe(0);
    expect(midCounts.acks).toBe(0);
    await expect(page.getByText(POLICY_B)).toBeVisible({ timeout: 15_000 });
    await expect(ack).toBeVisible();
    await expect(ack).not.toBeChecked();
    await ack.check();
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(page.getByText(/cancelled/i).first()).toBeVisible({ timeout: 15_000 });
    expect((await apptState(appointmentId)).status).toBe("cancelled");
    const after = await counts(appointmentId);
    expect(after.audits).toBe(1);
    expect(after.acks).toBe(1);
    const ackRow = (
      await sql<{ snapshot: string }>(
        `select cancellation_policy_text_snapshot as snapshot
           from public.appointment_policy_acknowledgements
          where appointment_id = $1`,
        [appointmentId],
      )
    )[0];
    expect(ackRow.snapshot).toBe(POLICY_B);
  });
  test("a reason and a note given before the page's scripts arrive reach the studio, a tick only from the running page", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    await setPolicy(seed.studioId, POLICY_A);
    await bookAppointment(page, seed);
    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    const [{ id: appointmentId }] = await getAppointmentsForClient(seed.studioId, clientId);
    const token = await getCancellationToken(seed.studioId, appointmentId);
    const reason = page.getByRole("combobox", { name: /reason/i });
    const [followUp, understood] = [page.locator("input[type=checkbox]").nth(0), page.locator("input[type=checkbox]").nth(1)];
    await page.goto(`/cancel/${token}`);
    await expect.poll(() => started(reason), { timeout: 30_000 }).toBe(true);
    const note = page.getByRole("textbox", { name: /anything else/i });
    await followUp.check();
    await understood.check();
    await note.fill("Typed before Back.");

    // On Back the browser itself refills the page. The note counts again, a consent does not.
    await page.goto("about:blank");
    const letScriptsIn = await holdScripts(page);
    await page.goBack({ waitUntil: "commit" });
    await expectNotStarted(reason);
    await expect(note).toHaveValue("Typed before Back.");
    await reason.selectOption({ label: "Not ready yet" });
    await understood.click({ force: true });
    await letScriptsIn();
    await expect.poll(() => started(reason), { timeout: 30_000 }).toBe(true);
    await expect(followUp).not.toBeChecked();
    await expect(understood).not.toBeChecked();
    await understood.check();
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(page.getByText(/cancelled/i).first()).toBeVisible({ timeout: 15_000 });
    expect(await sql(
      `select details->>'reason' as reason, details->>'note' as note, details->>'follow_up_allowed' as follow_up
         from public.appointment_audit where appointment_id = $1 and action = 'cancelled'`,
      [appointmentId],
    )).toEqual([{ reason: "not_ready", note: "Typed before Back.", follow_up: "false" }]);
    expect((await counts(appointmentId)).acks).toBe(1);
  });
  test("an unchanged policy still cancels normally, with evidence", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    await setPolicy(seed.studioId, POLICY_A);
    await bookAppointment(page, seed);
    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    const appointmentId = appointments[0].id;
    const token = await getCancellationToken(seed.studioId, appointmentId);
    await page.goto(`/cancel/${token}`);
    await expect(page.getByText(POLICY_A)).toBeVisible();
    await page.getByRole("checkbox", { name: /policy|policies|acknowledge/i }).check();
    await page.getByRole("button", { name: /cancel appointment/i }).click();
    await expect(page.getByText(/cancelled/i).first()).toBeVisible({ timeout: 15_000 });
    expect((await apptState(appointmentId)).status).toBe("cancelled");
    const c = await counts(appointmentId);
    expect(c.audits).toBe(1);
    expect(c.acks).toBe(1);
  });
});
