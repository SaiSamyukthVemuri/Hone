import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { getOwnerPractitionerId, getStudioServiceOrder, seedE2eStudio, seedE2eTiedServices, seedServiceEligibility, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
const T = 60_000;
function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
async function openBookingForm(page: Page, slug: string) {
  await page.goto(`/book/${slug}`);
  await page.getByRole("button", { name: /new client/i }).first().click();
  await expect(page.locator("select").first()).toBeVisible({ timeout: T });
}
test.describe("the public booking page after a staff change", () => {
  test.setTimeout(T * 3);
  test("an owner moving a consultation to the top also moves it in the new-client picker", async ({ page }) => {
    const studio = await seedE2eStudio(undefined, { booking: "legacy" });
    const services = await seedE2eTiedServices(studio.studioId, ["Alpha consultation", "Zulu consultation"]);
    const first = services["Alpha consultation"];
    const last = services["Zulu consultation"];
    await sql("update public.services set modality = 'consultation' where studio_id = $1 and id in ($2, $3)", [studio.studioId, first, last]);
    const owner = await getOwnerPractitionerId(studio.studioId);
    for (const id of [first, last]) await seedServiceEligibility(studio.studioId, id, owner);
    const orderInPicker = async () => {
      await openBookingForm(page, studio.slug);
      const options = page.getByRole("combobox", { name: /^service\b/i }).locator("option");
      return options.evaluateAll((nodes, ids) => nodes
        .map(node => (node as HTMLOptionElement).value)
        .filter(value => ids.includes(value)), [first, last]);
    };
    expect(await orderInPicker()).toEqual([first, last]);
    await loginAsOwner(page, studio);
    await page.goto("/settings/services");
    await page.getByRole("button", { name: "Reorder services" }).click();
    await page.getByTestId(`move-top-${last}`).click();
    await expect.poll(async () => (await getStudioServiceOrder(studio.studioId))[0]?.name).toBe("Zulu consultation");
    expect(await orderInPicker()).toEqual([last, first]);
  });
  test("the opening one buffer after an existing visit is listed, and the gap is not", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    const tz = (await sql<{ timezone: string }>(`select timezone from public.studios where id = $1`, [seed.studioId]))[0]!.timezone;
    const today = (await sql<{ d: string }>(`select to_char((now() at time zone $1)::date, 'YYYY-MM-DD') as d`, [tz]))[0]!.d;
    const day = addDays(today, 2);
    await sql(`update public.studios set buffer_minutes = 20, practitioner_capacity_enabled = true where id = $1`, [seed.studioId]);
    const owner = (await sql<{ id: string }>(`select id from public.practitioners where studio_id = $1 and role = 'owner'`, [seed.studioId]))[0]!.id;
    const service = (await sql<{ id: string }>(`select id from public.services where studio_id = $1 limit 1`, [seed.studioId]))[0]!.id;
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name) values ($1,$2,'Existing visit')`, [clientId, seed.studioId]);
    await sql(
      `insert into public.appointments (id, studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, status)
       values ($1,$2,$3,$4,$5, (($6::date + time '10:00') at time zone $7), (($6::date + time '11:00') at time zone $7), 60, 'confirmed')`,
      [randomUUID(), seed.studioId, clientId, owner, service, day, tz],
    );
    const userId = randomUUID();
    const email = `staffchg-${userId.slice(0, 8)}@harness.local`;
    await sql(`insert into auth.users (id, email) values ($1,$2)`, [userId, email]);
    await sql(`insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1,$2,$3,'Second',$4,'practitioner',true)`, [
      randomUUID(),
      seed.studioId,
      userId,
      email,
    ]);
    const held = await sql<{ ok: boolean }>(
      `select (r.ends_at = a.ends_at) as ok from public.studio_calendar_reservations r join public.appointments a on a.id = r.source_id
        where r.studio_id = $1 and r.source_kind = 'appointment'`,
      [seed.studioId],
    );
    expect(held.length).toBe(1);
    expect(held[0]!.ok, "the reservation must end at the appointment's real end after the staff change").toBe(true);
    await openBookingForm(page, seed.slug);
    const dateInput = page.locator('input[type="date"]').first();
    await expect(dateInput).toBeVisible({ timeout: T });
    await dateInput.fill(day);
    const anySlot = page.getByRole("button", { name: /\d{1,2}:\d{2}\s*(AM|PM)/i }).first();
    await expect(anySlot).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^\s*11:20\s*AM\s*$/i })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^\s*11:(0\d|1\d)\s*AM\s*$/i })).toHaveCount(0);
  });
});
