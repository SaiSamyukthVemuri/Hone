import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { getOwnerPractitionerId, getStudioServiceOrder, seedClientInStudio, seedE2eStudio, seedE2eTiedServices, seedServiceEligibility, sql } from "./helpers/seed";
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

test("the owner books a staff-only consultation without publishing it, even across archive and restore", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const studio = await seedE2eStudio(undefined, { booking: "legacy" });
  const { clientId } = await seedClientInStudio(studio.studioId, "Staff service");
  const name = "Individual consultation";
  await loginAsOwner(page, studio);
  await page.goto("/settings/services");
  await page.getByRole("button", { name: "+ Add service", exact: true }).click();
  const form = page.getByRole("form", { name: "New service" });
  await form.getByLabel("Service name").fill(name);
  await form.getByRole("radio", { name: "Staff only" }).check();
  await form.locator('input[name="default_duration_minutes"]').fill("30");
  await form.getByLabel("Price").fill("85");
  await form.getByLabel("Modality").selectOption("consultation");
  await form.getByRole("button", { name: "Add service", exact: true }).click();
  await expect(page.getByText(`Added ${name} for staff only.`, { exact: true })).toBeVisible();
  const [service] = await sql<{ id: string; active: boolean; staff_booking: string }>(
    "select id, active, staff_booking from public.services where studio_id=$1 and name=$2", [studio.studioId, name],
  );
  expect(service).toMatchObject({ active: false, staff_booking: "enabled" });

  const publicPage = await browser.newPage();
  async function checkPublicMenu() {
    const response = await publicPage.request.get(`/book/${studio.slug}?service_id=${service.id}`);
    expect(response.ok()).toBe(true);
    const html = await response.text();
    expect(html).toContain(studio.serviceName);
    expect(html).not.toContain(name);
    await publicPage.goto(`/book/${studio.slug}`);
    const picker = publicPage.getByRole("combobox", { name: /^service\b/i });
    // The server-rendered button can paint before the form hydrates.
    const newClient = publicPage.getByRole("button", { name: /new clients · book a consultation/i });
    await expect(async () => {
      if (await newClient.isVisible()) await newClient.click({ timeout: 2_000 });
      await expect(picker).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(picker.locator("option").filter({ hasText: studio.serviceName })).toHaveCount(1);
    await expect(picker.locator(`option[value="${service.id}"]`)).toHaveCount(0);
  }
  try {
    await checkPublicMenu();
    await page.getByTestId(`service-row-${service.id}`).getByRole("button", { name: `Edit ${name}` }).click();
    await expect(page.getByRole("button", { name: "Show in booking" })).toHaveCount(0);
    await page.getByRole("button", { name: "Archive service" }).click();
    await page.getByRole("button", { name: "Restore for staff" }).click();
    await expect(page.getByRole("button", { name: "Archive service" })).toBeEnabled();
    await page.goto(`/clients/${clientId}`);
    await page.getByRole("button", { name: "Book appointment", exact: true }).click();
    const servicePicker = page.getByRole("combobox", { name: /^service\b/i });
    await expect(servicePicker.locator(`option[value="${service.id}"]`)).toContainText("Staff only");
    await servicePicker.selectOption(service.id);
    await page.getByRole("button", { name: /^\d{1,2}:\d{2}\s?(AM|PM)$/i }).last().click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await page.waitForURL(/\/calendar\//);
    expect(await sql("select service_id from public.appointments where studio_id=$1 and client_id=$2",
      [studio.studioId, clientId])).toEqual([{ service_id: service.id }]);
    await checkPublicMenu();
  } finally {
    await publicPage.close();
  }
});
