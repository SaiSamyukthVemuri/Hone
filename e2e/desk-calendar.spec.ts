import { test, expect, devices, type Page, type Response, type TestInfo } from "@playwright/test";
import { signInAsDesk } from "./helpers/desk";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import {
  getE2eServiceId, getOwnerPractitionerId, seedE2eClient,
  seedE2eMember, seedE2eStudio, sql,
} from "./helpers/seed";

test("reception sees client names, opens contact details, and books an afternoon visit from the studio calendar", async ({ page }) => {
  const studio = await seedE2eStudio();
  const member = await seedE2eMember(studio);
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  const { clientId } = await seedE2eClient(studio);
  const clientName = "Ari Rowan";
  const phone = "+14165550188";
  const { clientId: returningId } = await seedE2eClient(studio);
  const returningName = "Morgan Vale";
  const returningEmail = `returning-${studio.runId}@harness.local`;
  await sql("update public.clients set name=$2, preferred_name=null, email=$3 where id=$1", [returningId, returningName, returningEmail]);
  await sql("update public.clients set name = 'Ari Account', preferred_name = $2, email = $3, phone = $4 where id = $1",
    [clientId, clientName, studio.clientEmail, phone]);
  const [{ local_day: date }] = await sql<{ local_day: string }>(`
    with slot as (
      select ((now() at time zone timezone)::date + 1 + time '13:00') at time zone timezone as starts, timezone
      from public.studios where id = $1
    ), booked as (
      insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
      select $1, $2, $3, $4, starts, starts + interval '30 minutes', starts + interval '30 minutes', 30, 0, 'confirmed' from slot
      returning starts_at
    )
    select to_char(booked.starts_at at time zone slot.timezone, 'YYYY-MM-DD') as local_day from booked, slot
  `, [studio.studioId, ownerId, clientId, serviceId]);

  await signInAsDesk(page, studio);

  // Every response the desk's pages and actions send for the rest of this test (documents, RSC payloads, server actions, the visit dialog):
  // what the browser RECEIVES, not only what is painted. Contacts are masked at the database (0422), so no response may carry a raw one.
  const sent: Promise<string>[] = [];
  page.on("response", (response: Response) => {
    if (new URL(response.url()).pathname.startsWith("/desk")) sent.push(response.text().catch(() => ""));
  });
  await page.goto(`/desk?view=month&date=${date}`);
  const visit = page.getByRole("button", { name: /Ari Rowan/ });
  await expect(visit).toBeVisible();
  await expect(page.getByText("Ari Account")).toHaveCount(0);
  await expect(page.getByText(studio.clientEmail)).toHaveCount(0);
  await visit.click();
  const details = page.getByRole("dialog", { name: "Appointment details" });
  await expect(details).toContainText(clientName);
  await expect(details).toContainText(studio.serviceName);
  await expect(details).toContainText("•••0188");
  await expect(details).not.toContainText(studio.clientEmail);
  await expect(details).not.toContainText(phone);
  await details.getByRole("button", { name: "Close" }).click();

  // Tomorrow has one owner visit and zero for the member. Filtering the owner
  // out must clear that visit; the empty practitioner's calendar remains usable.
  const owner = page.getByRole("checkbox", { name: /E2E Owner/ });
  await owner.uncheck();
  await expect(visit).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: member.displayName })).toBeChecked();
  await owner.check();

  for (const mode of ["Week", "Day", "Month"]) {
    await page.getByRole("link", { name: mode, exact: true }).click();
    // Wait for the navigation itself: the visit is already visible on the old view, and a late commit would reset an open booking panel.
    await expect(page).toHaveURL(new RegExp(`view=${mode.toLowerCase()}`));
    await expect(visit.first()).toBeVisible();
  }
  await page.getByRole("button", { name: "Find time", exact: true }).first().click();
  const book = page.getByRole("region", { name: "Desk booking" });
  await expect(book.getByLabel("From", { exact: true })).toHaveValue(date);
  await book.getByRole("combobox", { name: "Service", exact: true }).selectOption(serviceId);
  await book.getByRole("combobox", { name: "Time of day", exact: true }).selectOption({ label: "Noon onward" });
  await book.getByRole("button", { name: "Search availability" }).click();
  await expect(book.getByRole("heading", { name: "First opening per practitioner" })).toBeVisible();
  await book.getByRole("button", { name: new RegExp(member.displayName) }).filter({ hasText: /PM/i }).first().click();
  await book.getByRole("textbox", { name: "Find an existing client" }).fill("Vale");
  await book.getByRole("button", { name: "Find client", exact: true }).click();
  await book.getByRole("button", { name: /^Morgan Vale/ }).click();

  const writes = () => sql<{ id: string }>(
    "select id from public.appointments where studio_id=$1 and client_id=$2 and practitioner_id=$3 and created_by_receptionist_id is not null",
    [studio.studioId, returningId, member.practitionerId],
  );
  expect(await writes()).toHaveLength(0);
  const mail = markResendLedger();
  await page.getByRole("button", { name: "Book appointment for Morgan Vale" }).click();
  await expect.poll(async () => (await writes()).length).toBe(1);
  await expect(visit).toBeVisible();
  const added = page.getByRole("button", { name: /Morgan Vale/ });
  await expect(added).toBeVisible();
  await added.click();
  await expect(details).toContainText(returningName);
  await expect(details).toContainText(/•••@.{2}….{3}/);
  await expect(details).not.toContainText(returningEmail);
  expect(readResendLedger(mail).filter(message => message.to === returningEmail)).toEqual([]);
  const bodies = await Promise.all(sent);
  expect(bodies.some(body => body.includes(clientName)), "the captured responses are the calendar's").toBe(true);
  for (const secret of [studio.clientEmail, returningEmail, phone, phone.slice(1), "Ari Account"]) {
    expect(bodies.filter(body => body.includes(secret)), `no desk response carries ${secret}`).toEqual([]);
  }
});

// A view change can commit LATE. The receptionist opens "Find an opening" and starts filling it in while the Month response is still in flight; when
// it lands, the calendar changes to Month and the open panel and what was typed into it stay exactly as they were. The Month response is HELD
// until the test releases it (not a timer), so the in-flight window is certain rather than raced.
test("a late view change replaces the calendar, not an open booking panel or what was typed into it", async ({ page }) => {
  const studio = await seedE2eStudio();
  await signInAsDesk(page, studio);

  let heldMonthResponses = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/desk\?.*view=month/, async route => {
    if (route.request().headers()["rsc"]) { heldMonthResponses += 1; await gate; }
    await route.continue();
  });

  await page.goto("/desk?view=week");
  const week = page.getByRole("link", { name: "Week", exact: true });
  const month = page.getByRole("link", { name: "Month", exact: true });
  await expect(week).toHaveAttribute("aria-current", "page");
  await month.click();
  await expect.poll(() => heldMonthResponses).toBe(1);
  await expect(week, "the Month view has not committed yet").toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "Find time", exact: true }).first().click();
  const book = page.getByRole("region", { name: "Desk booking" });
  const typedDate = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  await book.getByRole("combobox", { name: "Time of day", exact: true }).selectOption({ label: "Noon onward" });
  await book.getByLabel("From", { exact: true }).fill(typedDate);
  await expect(book.getByLabel("From", { exact: true })).toHaveValue(typedDate);

  release(); // the slow Month response lands now
  await expect(month).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/view=month/);
  await expect(week).not.toHaveAttribute("aria-current", "page");

  await expect(book.getByRole("heading", { name: "Find an opening" }), "the panel was closed by the late commit").toBeVisible();
  await expect(book.getByRole("combobox", { name: "Time of day", exact: true })).toHaveValue("pm");
  await expect(book.getByLabel("From", { exact: true })).toHaveValue(typedDate);
});

// An empty, bookable time in the Day grid books that practitioner at that time through the existing finder, and each appointment carries its
// practitioner's colour. At desktop size (a mouse press on a quarter cell) and on an EMULATED iPad (Chromium with the iPad (gen 7) viewport, touch
// and a coarse pointer; not Safari and not a device), where the hour's touch cell is tapped.
const { defaultBrowserType: _ipadEngine, ...EMULATED_IPAD } = devices["iPad (gen 7)"];
void _ipadEngine;

async function bookFromTimeCell(page: Page, testInfo: TestInfo, device: "desktop" | "emulated-ipad") {
  const studio = await seedE2eStudio();
  const member = await seedE2eMember(studio);
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.practitioners set color = 'rose' where id = $1", [ownerId]);
  await sql("update public.practitioners set color = 'teal' where id = $1", [member.practitionerId]);
  const { clientId } = await seedE2eClient(studio);
  await sql("update public.clients set name = 'Rowan Ash', preferred_name = null where id = $1", [clientId]);
  const [{ local_day: date }] = await sql<{ local_day: string }>(`
    with slot as (
      select ((now() at time zone timezone)::date + 1 + time '10:00') at time zone timezone as starts, timezone
      from public.studios where id = $1
    ), booked as (
      insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
      select $1, $2, $3, $4, starts, starts + interval '60 minutes', starts + interval '60 minutes', 60, 0, 'confirmed' from slot
      returning starts_at
    )
    select to_char(booked.starts_at at time zone slot.timezone, 'YYYY-MM-DD') as local_day from booked, slot
  `, [studio.studioId, ownerId, clientId, serviceId]);

  await signInAsDesk(page, studio);
  await page.goto(`/desk?view=day&date=${date}`);
  const card = page.getByRole("button", { name: /Rowan Ash · .* · E2E Owner/ });
  await expect(card).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`desk-day-${device}.png`), fullPage: true });

  const cell = page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from 2:00 PM`, exact: true });
  if (device === "emulated-ipad") {
    await expect(cell, "a touch screen shows that the hour can be tapped").toHaveText("+ Book");
    expect((await cell.boundingBox())!.height, "the touch cell clears the 44px floor").toBeGreaterThanOrEqual(44);
    await cell.tap();
  } else {
    await cell.click();
  }

  const book = page.getByRole("region", { name: "Desk booking" });
  await expect(book.getByRole("heading", { name: "Book appointment" })).toBeVisible();
  await book.getByRole("combobox", { name: "Service", exact: true }).selectOption(serviceId);
  await page.screenshot({ path: testInfo.outputPath(`desk-booking-prefilled-${device}.png`), fullPage: true });
  await book.getByRole("button", { name: "Check selected time" }).click();
  await book.getByRole("textbox", { name: "Find an existing client" }).fill("Rowan");
  await book.getByRole("button", { name: "Find client", exact: true }).click();
  await book.getByRole("button", { name: /^Rowan Ash/ }).click();
  await book.getByRole("button", { name: "Book appointment for Rowan Ash" }).click();
  // The existing command books it: the server re-checked the time and the receptionist's access.
  await expect.poll(async () => (await sql<{ local_time: string }>(
    `select to_char(a.starts_at at time zone s.timezone, 'HH24:MI') as local_time from public.appointments a join public.studios s on s.id = a.studio_id
      where a.studio_id = $1 and a.practitioner_id = $2 and a.created_by_receptionist_id is not null`,
    [studio.studioId, member.practitionerId])).map(r => r.local_time)).toEqual(["14:00"]);
  await expect(page.getByRole("button", { name: /Rowan Ash · .* · E2E Member/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`desk-day-booked-${device}.png`), fullPage: true });
}

test("desktop: a time cell in the Day grid books that practitioner at that time", async ({ page }, testInfo) => {
  await bookFromTimeCell(page, testInfo, "desktop");
});

test.describe("emulated iPad", () => {
  test.use({ ...EMULATED_IPAD });
  test("emulated iPad: tapping an hour cell in the Day grid books that practitioner at that time", async ({ page }, testInfo) => {
    await bookFromTimeCell(page, testInfo, "emulated-ipad");
  });
});
