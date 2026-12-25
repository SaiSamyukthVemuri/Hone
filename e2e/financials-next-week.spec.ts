import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { seedE2eMember, seedE2eStudio, seedStudioWideDefault, sql, type E2eSeed } from "./helpers/seed";

let seed: E2eSeed;
let member: Awaited<ReturnType<typeof seedE2eMember>>;
const day: Record<"mon" | "tue" | "wed" | "sat", string> = { mon: "", tue: "", wed: "", sat: "" };
const ids: Record<string, string> = {};

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  member = await seedE2eMember(seed);
  const s = seed.studioId;
  await sql("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'CA','cad','operator','synthetic e2e')", [s]);
  const [zone] = await sql<{ timezone: string; owner: string }>("select s.timezone, (select id from public.practitioners p where p.studio_id = s.id and p.role = 'owner') as owner from public.studios s where s.id = $1", [s]);
  const [week] = await sql<{ today: string; sunday: string }>("select today::text, (today - extract(dow from today)::int + 7)::text as sunday from (select (now() at time zone $1)::date as today) t", [zone!.timezone]);
  const after = (n: number) => new Date(Date.parse(week!.sunday + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
  Object.assign(day, { mon: after(1), tue: after(2), wed: after(3), sat: after(6) });
  const service = async (name: string, cents: number | null) => (await sql<{ id: string }>("insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values ($1,$2,'electrolysis',60,$3,true) returning id", [s, name, cents]))[0]!.id;
  // The seeded studio works 06:00 to 22:00 every day. Tuesday is closed here.
  await seedStudioWideDefault(s, 2, false, null, null);
  const priced = await service("Electrolysis 60 min", 12000);
  const open = await service("Patch test", null);
  const visit = async (key: string, client: string, on: string, time: string, serviceId: string, practitioner: string, status = "confirmed") => {
    const [c] = await sql<{ id: string }>("insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4) returning id", [randomUUID(), s, client, `e2e-${key}-${seed.runId}@harness.local`]);
    const [a] = await sql<{ id: string }>(
      `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status, cancelled_at)
       select $1,$2,$3,$4, t, t + interval '60 minutes', 60, 0, t + interval '60 minutes', $8, case when $8 = 'cancelled' then now() end from (select ($5::date + $6::time) at time zone $7 as t) x returning id`,
      [s, c!.id, practitioner, serviceId, on, time, zone!.timezone, status]);
    ids[key] = a!.id;
    return c!.id;
  };
  const own = await visit("own", "Mara Lindqvist", day.mon, "09:00", priced, zone!.owner);
  await sql("insert into public.client_pricing (studio_id, client_id, service_name, price_cents, effective_from) values ($1,$2,'Electrolysis 60 min',9500,'2026-01-01')", [s, own]);
  await visit("second", "Theo Okafor", day.mon, "10:30", priced, member.practitionerId);
  await visit("unpriced", "June Castellanos", day.mon, "13:00", open, zone!.owner);
  await visit("cancelled", "Priya Raman", day.tue, "09:00", priced, zone!.owner, "cancelled");
  await visit("last", "Noel Abara", day.sat, "15:00", priced, member.practitionerId);
  await visit("done", "Ines Varga", week!.today, "00:15", priced, zone!.owner, "completed");
  await sql("insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1,$2,'paid_cash',10000,'cad',12000,$3)", [s, ids.done, zone!.owner]);
});

test("the owner sees next week by day, opens an appointment and comes back to the same place", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto("/financials");
  const section = page.getByTestId("booked-ahead");
  await expect(section).toContainText("$335.00 CAD");
  await expect(section).toContainText("4 appointments booked");
  await expect(section).toContainText("1 without a price, not in the amount");
  const lines = section.getByRole("listitem");
  await expect(lines).toHaveCount(7);
  await expect(section.getByText("No bookings")).toHaveCount(4);
  await expect(section.getByText("Closed")).toHaveCount(1);
  await expect(section.getByTestId("booked-hours")).toHaveText(/4 h booked\s*92 h open\s*4% booked/);
  await expect(section).not.toContainText("Priya Raman");
  await expect(section).toContainText(/This week so far\s*Completed\s*\$120\.00 CAD\s*Collected for this week's visits\s*\$100\.00 CAD/);

  const monday = section.getByRole("button", { name: /3 appointments, 1 without a price/ });
  await monday.focus();
  await page.keyboard.press("Enter");
  await expect(monday).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL(new RegExp("day=" + day.mon));
  await expect(section.getByRole("link", { name: /Mara Lindqvist/ })).toContainText("$95.00 CAD");
  await expect(section.getByRole("link", { name: /Theo Okafor/ })).toContainText(/1 h, .*E2E Member/);
  await expect(section.getByRole("link", { name: /June Castellanos/ })).toContainText("No price");
  for (const [name, width, height] of [["1440", 1440, 900], ["768", 768, 1024], ["390", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name + " sideways").toBeLessThanOrEqual(0);
    for (const control of await section.locator("a, button").all()) expect((await control.boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: info.outputPath(`next-week-${name}.png`) });
    await page.screenshot({ path: info.outputPath(`next-week-${name}-full.png`), fullPage: true });
  }

  for (const back of ["browser", "page"] as const) {
    await section.getByRole("link", { name: /Theo Okafor/ }).click();
    await expect(page).toHaveURL(new RegExp("/calendar/" + ids.second));
    if (back === "browser") await page.goBack();
    else await page.getByRole("link", { name: "← Financials" }).click();
    await expect(page).toHaveURL(new RegExp("/financials\\?.*day=" + day.mon));
    await expect(section.getByRole("link", { name: /Theo Okafor/ })).toBeVisible();
  }
  await page.reload();
  await expect(section.getByRole("link", { name: /Theo Okafor/ })).toBeVisible();

  await section.getByRole("link", { name: "Week after next" }).click();
  await expect(section).toContainText("No appointments booked");
  await section.getByRole("link", { name: "Rest of this week" }).click();
  await expect(page).toHaveURL(/ahead=this/);
  await expect(section.getByRole("link", { name: "Rest of this week" })).toHaveAttribute("aria-current", "true");
});

test("a practitioner who is not the owner sees none of it", async ({ page }) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/financials");
  await expect(page.getByText("Only the studio owner can see studio financials.")).toBeVisible();
  await expect(page.getByTestId("booked-ahead")).toHaveCount(0);
  expect(await page.content()).not.toContain("Theo Okafor");
});
