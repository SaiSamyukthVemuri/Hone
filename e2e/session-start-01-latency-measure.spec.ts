import { test, expect } from "@playwright/test";

import { seedE2eStudio, seedE2eClient, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 60_000;

test.skip(
  process.env.HONE_PERF_TIMING !== "1",
  "measurement rig: run with HONE_PERF_TIMING=1",
);

async function recordFirstUsefulContent(page: import("@playwright/test").Page, label: string) {
  const heading = page.getByRole("heading", { name: /session$/i }).first();
  await expect(heading).toBeVisible({ timeout: T });

  const chartUrl = page.url();
  await page.goto(chartUrl);
  await expect(heading).toBeVisible({ timeout: T });

  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!n) return null;
    return {
      nav_url: n.name,
      ttfb_ms: Math.round(n.responseStart - n.requestStart),
      request_to_response_end_ms: Math.round(n.responseEnd - n.requestStart),
      dom_interactive_ms: Math.round(n.domInteractive - n.startTime),
      dom_content_loaded_ms: Math.round(n.domContentLoadedEventEnd - n.startTime),
    };
  });
  console.log(`[FUC] ${JSON.stringify({ scenario: label, ...(nav ?? {}) })}`);
}

test.describe("SESSION-START-01 latency measurement", () => {
  test("scenario A — start a session with NO linked appointment", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}/sessions/new`);
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });

    await recordFirstUsefulContent(page, "A");
  });

  test("scenario B — start from a linked confirmed PAST appointment", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);

    const practitionerId = (
      await sql<{ id: string }>(
        `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
        [seed.studioId],
      )
    )[0]?.id;
    expect(practitionerId, "seeded studio must have an owner practitioner").toBeTruthy();

    const rows = await sql<{ id: string }>(
      `insert into public.appointments
         (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at,
          duration_minutes, status)
       values ($1, $2, $3,
               (select id from public.services where studio_id = $1 and active limit 1),
               now() - interval '2 hours', now() - interval '1 hour', 60, 'confirmed')
       returning id`,
      [seed.studioId, clientId, practitionerId],
    );
    const appointmentId = rows[0]?.id;
    expect(appointmentId, "the linked-appointment scenario needs an appointment").toBeTruthy();

    await loginAsOwner(page, seed);
    await page.goto(
      `/clients/${clientId}/sessions/new?appointment_id=${appointmentId}`,
    );
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
    await recordFirstUsefulContent(page, "B");
  });
  test("scenario C — postcare ARMED: auto_on_complete + non-consultation + aftercare", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);

    const practitionerId = (
      await sql<{ id: string }>(
        `select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`,
        [seed.studioId],
      )
    )[0]?.id;

    await sql(
      `update public.studios
          set postcare_delivery_mode = 'auto_on_complete',
              postcare_aftercare_text = 'Keep the area clean and dry for 24 hours.'
        where id = $1`,
      [seed.studioId],
    );
    const serviceId = (
      await sql<{ id: string }>(
        `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active, modality)
         values ($1, 'E2E Electrolysis Treatment', 60, 12000, true, 'electrolysis')
         returning id`,
        [seed.studioId],
      )
    )[0]?.id;
    expect(serviceId, "postcare scenario needs a non-consultation service").toBeTruthy();

    const apptId = (
      await sql<{ id: string }>(
        `insert into public.appointments
           (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at,
            duration_minutes, status)
         values ($1, $2, $3, $4,
                 now() - interval '2 hours', now() - interval '1 hour', 60, 'confirmed')
         returning id`,
        [seed.studioId, clientId, practitionerId, serviceId],
      )
    )[0]?.id;

    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/sessions/new?appointment_id=${apptId}`);
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
    await recordFirstUsefulContent(page, "C");

    // NOT ASSERTED: that a provider round-trip time was observed. Without a
    // real Resend key the transport fails fast, so this scenario measures the
    // postcare DB join and the transport ATTEMPT — never real provider
    // latency. That boundary is stated in the handoff rather than papered over.
  });

  test("scenario D — LASER session, so the laser-only read in the wave runs", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}/sessions/new`);
    await page.getByRole("button", { name: /laser/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
    await recordFirstUsefulContent(page, "D");
  });
});
