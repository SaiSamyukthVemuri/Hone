import { test, expect } from "@playwright/test";
import { expectPathRefused, signInAsDesk } from "./helpers/desk";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eClient, seedE2eStudio, sql } from "./helpers/seed";

// 0434 desk checkout: the front desk records how the client paid in person, at the visit's price. Owner-only money actions are not offered.

async function completedVisit(studio: Awaited<ReturnType<typeof seedE2eStudio>>, clientName: string) {
  await sql("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'CA','cad','operator','synthetic')", [studio.studioId]);
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.services set price_cents = 12000 where id = $1", [serviceId]);
  const { clientId } = await seedE2eClient(studio);
  await sql("update public.clients set name = $2, preferred_name = null where id = $1", [clientId, clientName]);
  const [{ id, local_day: date }] = await sql<{ id: string; local_day: string }>(`
    with slot as (
      select ((now() at time zone timezone)::date - 1 + time '13:00') at time zone timezone as starts, timezone
      from public.studios where id = $1
    ), booked as (
      insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
      select $1, $2, $3, $4, starts, starts + interval '30 minutes', starts + interval '30 minutes', 30, 0, 'completed' from slot
      returning id, starts_at
    )
    select booked.id, to_char(booked.starts_at at time zone slot.timezone, 'YYYY-MM-DD') as local_day from booked, slot
  `, [studio.studioId, ownerId, clientId, serviceId]);
  return { appointmentId: id, date };
}

test("the front desk checks out a completed visit by recording cash at its price, attributed to the receptionist", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { appointmentId, date } = await completedVisit(studio, "Robin Desk");
  const deskUser = await signInAsDesk(page, studio);
  await page.goto(`/desk?view=month&date=${date}`);
  await page.getByRole("button", { name: /Robin Desk/ }).click();
  const details = page.getByRole("dialog", { name: "Appointment details" });
  const checkout = details.getByTestId("desk-checkout");
  await expect(checkout.getByTestId("desk-checkout-amount")).toHaveText("$120.00 CAD");
  // Least privilege: no refund, waiver, price change, card charge or split control is offered at the desk.
  await expect(details.getByText(/refund|waive|still owes|split|charge card/i)).toHaveCount(0);
  await expect(details.getByRole("spinbutton")).toHaveCount(0);

  await checkout.getByRole("radio", { name: "Cash" }).check();
  await checkout.getByRole("button", { name: "Record payment" }).click();
  await checkout.getByRole("button", { name: "Confirm Cash · $120.00 CAD" }).click();
  await expect(checkout.getByRole("status").filter({ hasText: "Payment recorded. The visit is checked out." })).toBeVisible();
  await expect(checkout.getByTestId("desk-checkout-paid")).toHaveText("Paid · Cash");

  const rows = await sql<{ method: string; amount_cents: number; recorded_by_practitioner_id: string | null; user_id: string }>(
    `select s.method, s.amount_cents, s.recorded_by_practitioner_id, r.user_id
       from public.appointment_settlements s join public.studio_receptionists r on r.id = s.recorded_by_receptionist_id
      where s.studio_id = $1 and s.appointment_id = $2`,
    [studio.studioId, appointmentId],
  );
  expect(rows).toEqual([{ method: "paid_cash", amount_cents: 12000, recorded_by_practitioner_id: null, user_id: deskUser }]);
});

test("DENIED: the receptionist still cannot open the owner's visit or billing pages, and a visit not yet completed has no checkout", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { appointmentId, date } = await completedVisit(studio, "Sky Pending");
  await sql("update public.appointments set status = 'confirmed' where id = $1", [appointmentId]);
  await signInAsDesk(page, studio);
  await page.goto(`/desk?view=month&date=${date}`);
  await page.getByRole("button", { name: /Sky Pending/ }).click();
  const checkout = page.getByRole("dialog", { name: "Appointment details" }).getByTestId("desk-checkout");
  await expect(checkout).toContainText("Checkout opens once the visit is completed.");
  await expect(checkout.getByRole("button", { name: "Record payment" })).toHaveCount(0);
  await expectPathRefused(page, `/calendar/${appointmentId}`);
  const written = await sql<{ n: string }>("select count(*)::text as n from public.appointment_settlements where appointment_id = $1", [appointmentId]);
  expect(written[0]?.n).toBe("0");
});
