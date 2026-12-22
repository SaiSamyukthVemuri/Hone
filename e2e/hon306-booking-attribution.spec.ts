import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import {
  getE2eServiceId,
  getOwnerPractitionerId,
  seedE2eClient,
  seedE2eMember,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";

// HON-306: who booked an appointment and who changed it, on Client profile ->
// Sessions and on appointment details. Synthetic studio, staff and client only.
const T = 20_000;
const DAY = 24 * 60 * 60 * 1000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 810, height: 1080 },
  { name: "mobile", width: 390, height: 844 },
] as const;

type Fixture = {
  seed: E2eSeed;
  clientId: string;
  member: { email: string; displayName: string; practitionerId: string };
  ownerName: string;
  ids: { ownBooked: string; deskMoved: string; clientBooked: string; noEvidence: string; formerBooked: string };
};

async function appointment(seed: E2eSeed, args: {
  clientId: string; practitionerId: string; serviceId: string; days: number;
  createdByPractitioner?: string | null; createdByReceptionist?: string | null;
}): Promise<string> {
  const startsAt = new Date(Date.now() + args.days * DAY);
  startsAt.setUTCMinutes(0, 0, 0);
  const endsAt = new Date(startsAt.getTime() + 60 * 60_000);
  const rows = await sql<{ id: string }>(
    `insert into public.appointments
       (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status, created_by_practitioner_id, created_by_receptionist_id, created_at)
     values ($1, $2, $3, $4, $5, $6, 60, 0, $6, 'confirmed', $7, $8, now() - interval '20 days') returning id`,
    [seed.studioId, args.clientId, args.practitionerId, args.serviceId, startsAt.toISOString(), endsAt.toISOString(),
      args.createdByPractitioner ?? null, args.createdByReceptionist ?? null],
  );
  return rows[0]!.id;
}

async function audit(appointmentId: string, actorType: string, actorId: string | null, action: string, details: object, daysAgo: number) {
  await sql(
    `insert into public.appointment_audit (appointment_id, actor_type, actor_id, action, details, created_at)
     values ($1, $2, $3, $4, $5::jsonb, now() - make_interval(days => $6))`,
    [appointmentId, actorType, actorId, action, JSON.stringify(details), daysAgo],
  );
}

async function fixture(): Promise<Fixture> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const member = await seedE2eMember(seed);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const serviceId = await getE2eServiceId(seed.studioId);
  const [{ display_name: ownerName }] = await sql<{ display_name: string }>(
    "select display_name from public.practitioners where id = $1", [ownerId]);
  const [{ id: deskId }] = await sql<{ id: string }>(
    `insert into public.studio_receptionists (studio_id, display_name, active)
     values ($1, $2, true) returning id`, [seed.studioId, `Sarah Desk ${seed.runId}`]);
  const [{ id: formerId }] = await sql<{ id: string }>(
    `insert into public.practitioners (studio_id, display_name, email, role, active)
     values ($1, $2, $3, 'practitioner', false) returning id`,
    [seed.studioId, `Robin Former ${seed.runId}`, `e2e-former-${seed.runId}@harness.local`]);

  const ownBooked = await appointment(seed, { clientId, practitionerId: ownerId, serviceId, days: 3, createdByPractitioner: ownerId });
  await audit(ownBooked, "practitioner", ownerId, "created", { source: "internal_booking_command_v2" }, 20);

  const deskMoved = await appointment(seed, { clientId, practitionerId: ownerId, serviceId, days: 4, createdByReceptionist: deskId });
  await audit(deskMoved, "receptionist", deskId, "created", { source: "receptionist_booking_command" }, 20);
  await audit(deskMoved, "practitioner", member.practitionerId, "moved", { source: "internal_move_reassign_command" }, 2);

  const clientBooked = await appointment(seed, { clientId, practitionerId: ownerId, serviceId, days: 5 });
  await audit(clientBooked, "client", null, "created", { source: "public_booking", email: `synthetic-${seed.runId}@harness.local`, notes: "Synthetic note" }, 20);

  const noEvidence = await appointment(seed, { clientId, practitionerId: ownerId, serviceId, days: 6 });

  const formerBooked = await appointment(seed, { clientId, practitionerId: ownerId, serviceId, days: 7, createdByPractitioner: formerId });
  await audit(formerBooked, "practitioner", formerId, "created", { source: "internal_booking_command_v2" }, 20);

  return { seed, clientId, member, ownerName, ids: { ownBooked, deskMoved, clientBooked, noEvidence, formerBooked } };
}

function rowFor(page: Page, appointmentId: string) {
  return page.getByTestId("client-appointment-timeline").locator("li").filter({
    has: page.locator(`a[href="/calendar/${appointmentId}"]`),
  });
}

test.describe("HON-306 booking attribution", () => {
  test("owner: Sessions credits each booking and the details page shows the history", async ({ page }) => {
    const f = await fixture();
    // 0519: a later rename does not rewrite the name stored on the audit row.
    await sql("update public.practitioners set display_name = $2 where id = $1", [f.member.practitionerId, `Renamed Later ${f.seed.runId}`]);
    await loginAsOwner(page, f.seed);

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/clients/${f.clientId}?tab=sessions`);
      await expect(page.getByTestId("client-appointment-timeline")).toBeVisible({ timeout: T });

      await expect(rowFor(page, f.ids.ownBooked).getByTestId("booking-attribution")).toHaveText("Booked by you");
      await expect(rowFor(page, f.ids.deskMoved).getByTestId("booking-attribution"))
        .toHaveText(`Booked by Sarah Desk ${f.seed.runId} · Receptionist · Rescheduled by ${f.member.displayName} · Practitioner`);
      await expect(rowFor(page, f.ids.clientBooked).getByTestId("booking-attribution")).toHaveText("Booked by client");
      await expect(rowFor(page, f.ids.noEvidence).getByTestId("booking-attribution")).toHaveText("Booked by Unknown");
      await expect(rowFor(page, f.ids.formerBooked).getByTestId("booking-attribution"))
        .toHaveText(`Booked by Robin Former ${f.seed.runId} · Former practitioner`);

      const lines = await page.getByTestId("booking-attribution").allInnerTexts();
      for (const line of lines) expect(line).not.toMatch(UUID);
      await expect(page.getByTestId("client-appointment-timeline")).not.toContainText("Synthetic note");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`sessions-${viewport.name}.png`), fullPage: true });

      await page.goto(`/calendar/${f.ids.deskMoved}`);
      const history = page.getByTestId("booking-history");
      await expect(history).toBeVisible({ timeout: T });
      await expect(history).toContainText(`Booked by Sarah Desk ${f.seed.runId} · Receptionist`);
      await expect(history.getByRole("list", { name: "Change history" })).toContainText(`Rescheduled by ${f.member.displayName} · Practitioner`);
      await expect(history).toContainText("Names and roles are as they were at the time. Older entries show them as they are now.");
      expect(await history.innerText()).not.toMatch(UUID);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await history.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`details-${viewport.name}.png`) });
    }

    await page.goto(`/calendar/${f.ids.clientBooked}`);
    const clientHistory = page.getByTestId("booking-history");
    await expect(clientHistory).toContainText("Booked by client");
    await expect(clientHistory).not.toContainText("harness.local");
    await expect(clientHistory).not.toContainText("Synthetic note");
  });

  test("non-owner practitioner: 'you' is relative and receptionist names stay owner-only", async ({ page }) => {
    const f = await fixture();
    await loginByMagicLink(page, f.member.email);
    await page.goto(`/clients/${f.clientId}?tab=sessions`);
    await expect(page.getByTestId("client-appointment-timeline")).toBeVisible({ timeout: T });

    await expect(rowFor(page, f.ids.ownBooked).getByTestId("booking-attribution")).toHaveText(`Booked by ${f.ownerName} · Owner`);
    await expect(rowFor(page, f.ids.deskMoved).getByTestId("booking-attribution"))
      .toHaveText("Booked by a receptionist · Rescheduled by you");
    await expect(page.getByTestId("client-appointment-timeline")).not.toContainText(`Sarah Desk ${f.seed.runId}`);
    await expect(rowFor(page, f.ids.noEvidence).getByTestId("booking-attribution")).toHaveText("Booked by Unknown");
  });
});
