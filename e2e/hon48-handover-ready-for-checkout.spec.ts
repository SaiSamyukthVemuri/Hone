import { test, expect, devices, type Browser, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  seedPractitionerDefault,
  seedServiceEligibility,
  getE2eServiceId,
  getOwnerPractitionerId,
  sql,
} from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";

// HON-48 / HON-44 (Sam, 5 Dec 2026), migration 0415. One synthetic studio per device (owner + two
// practitioners, capacity booking on), a visit assigned to practitioner Pat that has already started:
//
//   1. Pat's chart exists (seeded as the row start_session writes, authored by Pat).
//   2. Pat hands the visit over to Quinn on the appointment page.
//   3. The owner sees the handover in the notification centre (who, from/to, a link) and in the log.
//   4. Pat, now unrelated, is not offered completion; Quinn (covering) completes the visit.
//   5. Quinn marks it Ready for checkout; the owner sees it on the dashboard roster and as a notification.
//   6. Pat's chart keeps Pat as its author; Quinn never relabelled it.
//
// Desktop 1280 and iPad portrait 820 x 1180 (Chromium emulation, not a physical iPad). Synthetic data only.

const { defaultBrowserType: _ipad, ...IPAD } = devices["iPad Pro 11"];
const DEVICES = [
  ["desktop", { viewport: { width: 1280, height: 900 } }],
  ["iPad portrait", { ...IPAD, viewport: { width: 820, height: 1180 } }],
] as const;

async function setup() {
  const seed = await seedE2eStudio();
  await setStudioCapacityEnabled(seed.studioId, true);
  await setStudioCapacityBookingEnabled(seed.studioId, true);
  const serviceId = await getE2eServiceId(seed.studioId);
  // A priced service: a $0 visit has nothing to collect, so it never shows Ready for checkout on the roster.
  await sql("update public.services set price_cents = 5000 where id = $1", [serviceId]);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const pat = await seedE2eMember(seed);
  const quinn = await seedE2eMember(seed);
  const names = { owner: `Synthetic Olive ${seed.runId}`, pat: `Synthetic Pat ${seed.runId}`, quinn: `Synthetic Quinn ${seed.runId}` };
  for (const [id, name] of [[ownerId, names.owner], [pat.practitionerId, names.pat], [quinn.practitionerId, names.quinn]]) {
    await sql("update public.practitioners set display_name=$3 where studio_id=$1 and id=$2", [seed.studioId, id, name]);
    if (id !== ownerId) await seedServiceEligibility(seed.studioId, serviceId, id);
    for (let wd = 0; wd <= 6; wd++) await seedPractitionerDefault(seed.studioId, id, wd, true, "00:00", "23:59");
  }
  const { clientId } = await seedE2eClient(seed);
  // Started one minute ago. seedE2eStudio picks a timezone where it is morning now, so the visit stays inside today.
  const [appt] = await sql<{ id: string }>(
    "insert into public.appointments (id,studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at,status) " +
      "select gen_random_uuid(),$1,$2,$3,$4,s,s+interval '15 minutes',15,0,s+interval '15 minutes','confirmed' " +
      "from (select now() - interval '1 minute' as s) t returning id",
    [seed.studioId, clientId, pat.practitionerId, serviceId],
  );
  // Pat's chart for this visit, authored by Pat (the shape start_session writes).
  const [session] = await sql<{ session_id: string }>(
    "insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) " +
      "values ($1,$2,$3,$3,'electrolysis',$4) returning id as session_id",
    [seed.studioId, clientId, pat.practitionerId, appt.id],
  );
  return { seed, serviceId, ownerId, pat, quinn, names, clientId, appointmentId: appt.id, patSessionId: session.session_id };
}

async function as(browser: Browser, device: object, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  await loginByMagicLink(page, email);
  return page;
}

for (const [label, device] of DEVICES) {
  test(`${label}: hand over, owner notified, covering practitioner completes, Ready for checkout`, async ({ browser }) => {
    test.setTimeout(180_000);
    const s = await setup();
    const owner = await as(browser, device, s.seed.ownerEmail);
    const pat = await as(browser, device, s.pat.email);
    const quinn = await as(browser, device, s.quinn.email);

    // 2. Pat hands the visit over to Quinn.
    await pat.goto(`/calendar/${s.appointmentId}`);
    const section = pat.getByTestId("handover-section");
    await expect(section).toBeVisible();
    await section.getByTestId("handover-target").selectOption(s.quinn.practitionerId);
    await section.getByTestId("handover-submit").click();
    // The page refreshes and Pat is no longer the assignee, so assert the durable state, not the transient message.
    await expect.poll(async () =>
      (await sql<{ practitioner_id: string }>("select practitioner_id from public.appointments where id=$1", [s.appointmentId]))[0].practitioner_id,
    ).toBe(s.quinn.practitionerId);
    await pat.reload();
    await expect(pat.getByRole("main")).toContainText(s.names.quinn);
    const log = await sql<{ actor_practitioner_id: string; previous_practitioner_id: string; new_practitioner_id: string }>(
      "select actor_practitioner_id, previous_practitioner_id, new_practitioner_id from public.appointment_handovers where appointment_id=$1",
      [s.appointmentId],
    );
    expect(log).toEqual([
      { actor_practitioner_id: s.pat.practitionerId, previous_practitioner_id: s.pat.practitionerId, new_practitioner_id: s.quinn.practitionerId },
    ]);

    // 3. The owner's notification centre names who, from and to, and links to the appointment; the log shows it.
    await owner.goto("/notifications");
    const note = owner.getByRole("link", { name: /Appointment handed over/ }).first();
    await expect(note).toBeVisible();
    await expect(note).toContainText(`${s.names.pat} handed over`);
    await expect(note).toContainText(`from ${s.names.pat} to ${s.names.quinn}`);
    await expect(note).toHaveAttribute("href", `/calendar/${s.appointmentId}`);
    await owner.goto(`/calendar/${s.appointmentId}`);
    await expect(owner.getByTestId("handover-log-entry")).toContainText(`${s.names.pat} handed over from ${s.names.pat} to ${s.names.quinn}`);

    // The notification is the owner's only: practitioners never see it.
    await quinn.goto("/notifications");
    await expect(quinn.getByText("Appointment handed over")).toHaveCount(0);

    // 4. Pat is now unrelated: no completion and no handover offered.
    await pat.goto(`/calendar/${s.appointmentId}`);
    await expect(pat.getByTestId("completion-not-assigned")).toBeVisible();
    await expect(pat.getByRole("button", { name: "Mark completed" })).toHaveCount(0);
    await expect(pat.getByTestId("handover-section")).toHaveCount(0);

    // Quinn, covering, is sent to start THEIR OWN chart, never into Pat's (Codex P1 on #1976); Pat's chart is
    // listed as Pat's.
    await quinn.goto(`/calendar/${s.appointmentId}`);
    await expect(quinn.getByTestId("appointment-chart-new-session")).toHaveAttribute(
      "href",
      `/clients/${s.clientId}/sessions/new?appointment_id=${s.appointmentId}`,
    );
    await expect(quinn.getByTestId("appointment-chart-session-link")).toHaveCount(0);
    await expect(quinn.getByTestId("earlier-sessions")).toContainText(`Earlier chart by ${s.names.pat}`);
    await expect(quinn.getByTestId("earlier-session-link")).toHaveAttribute("href", `/clients/${s.clientId}/sessions/${s.patSessionId}`);
    await quinn.goto("/dashboard");
    const quinnChart = quinn.getByTestId("today-chart").and(quinn.locator(`[href*="appointment_id=${s.appointmentId}"]`));
    await expect(quinnChart).toHaveCount(1);
    await expect(quinn.locator(`[data-testid="today-chart"][href$="/sessions/${s.patSessionId}"]`)).toHaveCount(0);

    // Quinn, covering, completes.
    await quinn.goto(`/calendar/${s.appointmentId}`);
    await quinn.getByRole("button", { name: "Mark completed" }).click();
    await quinn.getByRole("alertdialog").getByRole("button", { name: "Mark completed" }).click();
    await expect.poll(async () =>
      (await sql<{ status: string }>("select status from public.appointments where id=$1", [s.appointmentId]))[0].status,
    ).toBe("completed");

    // 5. Ready for checkout.
    await quinn.reload();
    await quinn.getByTestId("ready-for-checkout-submit").click();
    await expect(quinn.getByTestId("ready-for-checkout-status")).toContainText(`Ready for checkout · marked by ${s.names.quinn}`);
    await owner.goto("/dashboard");
    await expect(owner.getByTestId("today-ready-for-checkout").first()).toHaveText("Ready for checkout");
    await owner.goto("/notifications");
    await expect(owner.getByRole("link", { name: /Ready for checkout/ }).first()).toContainText(`${s.names.quinn} marked`);

    // 6. Pat's chart keeps its author; Quinn's work would be a separate session.
    const [chart] = await sql<{ practitioner_id: string; performed_by_practitioner_id: string }>(
      "select practitioner_id, performed_by_practitioner_id from public.sessions where id=$1",
      [s.patSessionId],
    );
    expect(chart).toEqual({ practitioner_id: s.pat.practitionerId, performed_by_practitioner_id: s.pat.practitionerId });

    for (const p of [owner, pat, quinn]) await p.context().close();
  });
}
