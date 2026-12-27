import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { enrollStudioInChartingRollout, getE2eServiceId, seedE2eActiveCardOnFile, seedE2eDashboardClient, seedE2eStudio, seedE2eTodayAppointment, sql } from "./helpers/seed";

// One press on Checkout while the page's scripts are held back. Once they have come, the window of that visit opens, once.
// Made-up studios only. Nothing is recorded: the window is only opened.
const VISITS = {
  completed: { status: "completed", startsMinutesFromNow: -50, endsMinutesFromNow: -5 },
  confirmed: { status: "confirmed", startsMinutesFromNow: -20, endsMinutesFromNow: 40 },
} as const;

type Place = "dashboard" | "chart" | "one of two charts";

async function pressBeforeScripts(page: Page, on: Place, kind: keyof typeof VISITS, how: "pointer" | "Enter", phone: boolean, meanwhile?: (page: Page) => Promise<void>) {
  const studio = await seedE2eStudio();
  // The seeded consultation is free, and a free visit has no payment to check out.
  await sql("update public.services set price_cents = 9000 where id = $1 and studio_id = $2", [await getE2eServiceId(studio.studioId), studio.studioId]);
  const { clientId } = await seedE2eDashboardClient(studio, { label: "Early press" });
  await seedE2eActiveCardOnFile(studio, clientId);
  const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId, withService: true, ...VISITS[kind] });
  let path = "/dashboard";
  if (on !== "dashboard") {
    await enrollStudioInChartingRollout(studio.studioId);
    // With the machine switches on, the electrolysis chart reads its machines by itself. Where they are on for everybody, this changes nothing.
    await sql("update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'");
    await sql("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing", [studio.studioId]);
    if (on === "one of two charts") await sql("update public.studios set separate_chart_per_treatment = true where id = $1", [studio.studioId]);
    const charts = await sql<{ id: string; modality: string }>(
      "insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id) select gen_random_uuid(), a.studio_id, a.client_id, a.practitioner_id, m, a.id from public.appointments a, unnest($2::text[]) m where a.id = $1 returning id, modality",
      [appointmentId, on === "chart" ? ["electrolysis"] : ["electrolysis", "laser"]],
    );
    path = `/clients/${clientId}/sessions/${charts.find((c) => on === "chart" || c.modality === "laser")!.id}`;
  }
  await loginAsOwner(page, studio);
  await page.waitForLoadState("load");

  const asked: { action: string; body: string }[] = [];
  page.on("request", (r) => { const action = r.headers()["next-action"]; if (action) asked.push({ action, body: r.postData() ?? "" }); });
  let release = () => {};
  const gate = new Promise<void>((go) => { release = go; });
  await page.route("**/_next/static/**/*.js*", async (route) => { await gate; await route.continue(); });
  await page.goto(path, { waitUntil: "commit" });
  const place = on === "dashboard" ? page.locator(`#appointment-${appointmentId}`) : page.locator("main");
  const button = place.getByRole("button", { name: "Checkout", exact: true }).filter({ visible: true }).first();
  await expect(button).toBeVisible({ timeout: 30_000 });
  // The seeded page moves to the current visit first; the press comes after that.
  await button.scrollIntoViewIfNeeded();
  if (how === "Enter") await button.press("Enter");
  else if (phone) await button.tap();
  else await button.click();
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
  await meanwhile?.(page);
  release();
  return { asked, appointmentId, button };
}

for (const [device, use] of [
  ["desktop", { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false }],
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(`a Checkout press before the page's scripts, ${device}`, () => {
    test.use(use);
    for (const kind of ["completed", "confirmed"] as const) {
      for (const [on, how] of [["dashboard", "pointer"], ["dashboard", "Enter"], ["chart", "pointer"], ["one of two charts", "pointer"]] as const) {
        test(`opens the window of a ${kind} visit once (${on}, ${how})`, async ({ page }) => {
          const { asked, appointmentId } = await pressBeforeScripts(page, on, kind, how, device === "phone");
          if (on === "one of two charts") await expect(page.getByTestId("other-visit-charts")).toContainText("This visit also has an electrolysis chart");
          const window = page.locator('[aria-modal="true"]');
          await expect(window).toBeVisible({ timeout: 20_000 });
          await expect(window).toHaveCount(1);
          await expect(window).toContainText("90.00", { timeout: 20_000 });
          expect(asked.length, "each read is asked once").toBe(new Set(asked.map((a) => a.action)).size);
          if (kind === "confirmed") {
            expect(asked.filter((a) => a.body.includes(appointmentId)), "one state read and one price read").toHaveLength(2);
            // The electrolysis chart itself reads the machines for its open form, with the chart's id and not the visit's.
            const others = () => asked.filter((a) => !a.body.includes(appointmentId)).map((a) => a.body.includes('"sessionId"'));
            if (on === "chart") await expect.poll(() => others().length, { timeout: 20_000 }).toBeGreaterThan(0);
            if (on !== "one of two charts") expect(others(), "nothing else is asked").toEqual(on === "chart" ? [true] : []);
          }
          expect(await sql("select status from public.appointments where id = $1", [appointmentId])).toEqual([{ status: VISITS[kind].status }]);
        });
      }
    }

    test("opens nothing when the scripts come more than five seconds later, and the next press opens it", async ({ page }) => {
      const { button } = await pressBeforeScripts(page, "dashboard", "completed", "pointer", device === "phone", (p) => p.waitForTimeout(5_500));
      const window = page.locator('[aria-modal="true"]');
      await expect.poll(() => button.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(1_000);
      await expect(window).toHaveCount(0);
      if (device === "phone") await button.tap(); else await button.click();
      await expect(window).toHaveCount(1);
    });
  });
}
