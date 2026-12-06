import { test, expect, devices, type Page, type Response, type TestInfo } from "@playwright/test";
import { signInAsDesk } from "./helpers/desk";
import { loginAsOwner } from "./helpers/flows";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import {
  getE2eServiceId, getOwnerPractitionerId, getStudioTimezone, seedE2eClient,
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

// Sam's Front Desk calendar (consolidates #1991 and #1992). Each journey runs on one device: desktop Chromium, an EMULATED phone (Chromium with the
// iPhone 13 viewport, touch and a coarse pointer) or an EMULATED iPad (iPad (gen 7)); neither is Safari or a device. The receptionist books from a
// time cell (tap) or a dragged range (mouse, or a finger after a long press); the booking goes through the existing desk command, the owner then
// sees the same appointment in their Calendar, and no response the browser receives carries a raw email or phone.
const { defaultBrowserType: _phoneEngine, ...EMULATED_PHONE } = devices["iPhone 13"];
const { defaultBrowserType: _ipadEngine, ...EMULATED_IPAD } = devices["iPad (gen 7)"];
void _phoneEngine; void _ipadEngine;

type Device = "desktop" | "emulated-phone" | "emulated-ipad";
type Gesture = "tap" | "mouse-drag" | "touch-drag" | "tap-0930-opening";
const LONG_NAME = "Alexandria Catherine Rowan-Santiago";

async function seedDeskWeek(opensAt?: "09:30" | "09:45") {
  const studio = await seedE2eStudio();
  const member = await seedE2eMember(studio);
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.practitioners set color = 'violet' where id = $1", [ownerId]);
  await sql("update public.practitioners set color = 'teal' where id = $1", [member.practitionerId]);
  // A second, longer service sorts after the seeded one, so a drag's 45 minutes picks it and a plain tap keeps the first.
  const [{ id: longServiceId }] = await sql<{ id: string }>(
    `insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
     values ($1, $2, 'consultation', 45, 0, true) returning id`, [studio.studioId, `ZZ Long visit ${studio.runId}`]);
  if (opensAt) {
    // A studio day that opens off the hour: the server's starts run 9:30, 10:30, ... (never 9:00 or 10:00), plus the start right after the
    // owner's 12:00-12:45 visit (12:45), which with capacity off holds the whole studio.
    await sql(`update public.studio_availability_default set open_time = $2, close_time = '17:00' where studio_id = $1`, [studio.studioId, opensAt]);
  }
  const ownerVisit = opensAt ? ["12:00", 45] as const : ["10:00", 60] as const;
  const { clientId } = await seedE2eClient(studio);
  const email = `long-${studio.runId}@harness.local`, phone = "+14165550147";
  await sql("update public.clients set name = $2, preferred_name = null, email = $3, phone = $4 where id = $1", [clientId, LONG_NAME, email, phone]);
  const [{ local_day: date }] = await sql<{ local_day: string }>(`
    with slot as (
      select ((now() at time zone timezone)::date + 1 + $5::time) at time zone timezone as starts, timezone
      from public.studios where id = $1
    ), booked as (
      insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
      select $1, $2, $3, $4, starts, starts + make_interval(mins => $6), starts + make_interval(mins => $6), $6, 0, 'confirmed' from slot
      returning starts_at
    )
    select to_char(booked.starts_at at time zone slot.timezone, 'YYYY-MM-DD') as local_day from booked, slot
  `, [studio.studioId, ownerId, clientId, serviceId, ownerVisit[0], ownerVisit[1]]);
  return { studio, member, ownerId, serviceId, longServiceId, clientId, email, phone, date };
}

function captureDeskResponses(page: Page) {
  const sent: Promise<string>[] = [];
  page.on("response", (response: Response) => {
    if (new URL(response.url()).pathname.startsWith("/desk")) sent.push(response.text().catch(() => ""));
  });
  return () => Promise.all(sent);
}

/** A short visit's card is drawn one row tall (to 10:43 for 10:15-10:30), but the start right after it stays the tap target: the browser's own
 * hit test at the 10:30 cell's centre lands on that cell, and a tap there books 10:30 (Codex P2 4814453575). */
async function tapRightAfterShortVisit(page: Page, testInfo: TestInfo, device: Device) {
  const { studio, member, clientId, serviceId, date } = await seedDeskWeek("09:45");
  await sql(`
    insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, blocked_ends_at, duration_minutes,
      buffer_minutes_snapshot, status)
    select $1, $2, $3, $4, (($5::date + time '10:15') at time zone s.timezone), (($5::date + time '10:30') at time zone s.timezone),
      (($5::date + time '10:30') at time zone s.timezone), 15, 0, 'confirmed'
    from public.studios s where s.id = $1`, [studio.studioId, member.practitionerId, clientId, serviceId, date]);
  await signInAsDesk(page, studio);
  await page.goto(`/desk?view=day&date=${date}`);
  const cell = page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from 10:30 AM`, exact: true });
  await cell.scrollIntoViewIfNeeded();
  await expect(cell).toBeVisible();
  const card = page.locator(`[data-desk-column][data-practitioner-id="${member.practitionerId}"] button[data-desk-card]`);
  await expect(card).toHaveCount(1);
  // A viewport screenshot, taken BEFORE measuring: a full-page one resizes the viewport while it captures, and on the emulated phone and
  // iPad the page came back scrolled about 35px away, so a point measured before it no longer lay over the same cell afterwards.
  await page.screenshot({ path: testInfo.outputPath(`desk-short-visit-${device}.png`) });
  const face = (await card.locator("[data-desk-card-face]").boundingBox())!;
  const box = (await cell.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  expect(face.y + face.height, "the drawn card overhangs the 10:30 cell's centre").toBeGreaterThan(y);
  expect(await page.evaluate(([px, py]) => (document.elementFromPoint(px, py)?.closest("[data-desk-start]") as HTMLElement | null)?.dataset.deskStart ?? null,
    [x, y] as const), "the browser's hit test at the 10:30 cell's centre").toBe(String(10 * 60 + 30));
  // Nothing runs between the hit test and the press at that same point.
  if (device === "desktop") await page.mouse.click(x, y);
  else await page.touchscreen.tap(x, y);
  await expect(page.getByRole("dialog", { name: "Appointment booking" })).toContainText(`${member.displayName} · ${date} · 10:30`);
}

/** A long press then a drag with a finger, through Chromium's touch input (Playwright has no touch-drag API). */
async function touchDrag(page: Page, x: number, fromY: number, toY: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: fromY }] });
  // The hold is the gesture itself (TOUCH_HOLD_MS is 450ms), not a wait for the app.
  await page.waitForTimeout(700);
  for (let step = 1; step <= 5; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: fromY + (toY - fromY) * step / 5 }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** An ordinary vertical swipe with a finger (no hold), through Chromium's touch input. */
async function touchSwipe(page: Page, x: number, fromY: number, toY: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: fromY }] });
  for (let step = 1; step <= 10; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: fromY + (toY - fromY) * step / 10 }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** A swipe over the grid's bookable cells scrolls the grid and starts no booking. */
async function swipeScrolls(page: Page, testInfo: TestInfo, device: Device) {
  const { studio, member, date } = await seedDeskWeek();
  await signInAsDesk(page, studio);
  await page.goto(`/desk?view=day&date=${date}`);
  const cell = page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from 11:00 AM`, exact: true });
  await cell.scrollIntoViewIfNeeded();
  await expect(cell).toBeVisible();
  const area = page.locator("[data-calendar-scroll-area]");
  const before = await area.evaluate(node => node.scrollTop);
  const box = (await cell.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  // The finger lands on a real cell inside the screen, and the grid has room to scroll: a red below means "did not scroll", nothing else.
  const viewport = page.viewportSize()!;
  expect(y, "the swipe starts on screen").toBeGreaterThan(0);
  expect(y, "the swipe starts on screen").toBeLessThan(viewport.height);
  // A tall screen (iPad) can open the grid already near its bottom, so the swipe goes whichever way has room: up the grid when there is room
  // below, otherwise back toward the morning.
  const below = await area.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  const down = below > 150;
  expect(down ? below : before, "room to scroll").toBeGreaterThan(150);
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("[data-desk-start]") !== null, [x, y] as const),
    "the swipe starts on a bookable cell").toBe(true);
  const distance = Math.min(240, down ? y - 5 : viewport.height - 5 - y);
  expect(distance, "room on screen for the finger to travel").toBeGreaterThan(110);
  await touchSwipe(page, x, y, down ? y - distance : y + distance);
  const moved = async () => Math.abs((await area.evaluate(node => node.scrollTop)) - before);
  await expect.poll(moved, { message: "the grid scrolled under the finger" }).toBeGreaterThan(100);
  await page.waitForTimeout(800); // longer than the hold: a swipe must not turn into a booking afterwards either
  await expect(page.getByRole("dialog", { name: "Appointment booking" })).toHaveCount(0);
  await expect(page.locator("[data-slot-selection]")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`desk-swipe-${device}.png`), fullPage: true });
}

async function deskJourney(page: Page, browser: import("@playwright/test").Browser, testInfo: TestInfo, device: Device, gesture: Gesture) {
  const seeded = await seedDeskWeek(gesture === "tap-0930-opening" ? "09:30" : undefined);
  const { studio, member, date } = seeded;
  await signInAsDesk(page, studio);
  const responses = captureDeskResponses(page);

  // Week: full client names on the cards, in the practitioner's colour, with the practitioner named beside it.
  await page.goto(`/desk?view=week&date=${date}`);
  const weekCard = page.getByRole("button", { name: new RegExp(`${LONG_NAME} · .* · E2E Owner`) });
  await expect(weekCard).toBeVisible();
  await expect(weekCard).toContainText(LONG_NAME);
  await expect(weekCard).toContainText("E2E Owner");
  await expect(weekCard.locator("[data-practitioner-color]").first()).toHaveAttribute("data-practitioner-color", "violet");
  await page.screenshot({ path: testInfo.outputPath(`desk-week-${device}.png`), fullPage: true });

  // Day: book the member from the grid.
  await page.goto(`/desk?view=day&date=${date}`);
  await expect(page.getByRole("button", { name: new RegExp(`${LONG_NAME} · .* · E2E Owner`) })).toBeVisible();
  let expected = "14:00";
  let expectedService = seeded.serviceId;
  const cellAt = (time: string) => page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from ${time}`, exact: true });
  if (gesture === "tap-0930-opening") {
    // Cells sit exactly at the server's starts for this practitioner and day: 9:30 and 10:30 from the opening, 12:45 after the owner's visit.
    for (const time of ["9:30 AM", "10:30 AM", "12:45 PM"]) await expect(cellAt(time), `a cell at ${time}`).toBeVisible();
    for (const time of ["9:00 AM", "10:00 AM", "12:00 PM"]) await expect(cellAt(time), `no cell at ${time}`).toHaveCount(0);
    expected = "10:30";
    await cellAt("10:30 AM").click();
  } else if (gesture === "tap") {
    const cell = page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from 2:00 PM`, exact: true });
    if (device === "desktop") await cell.click();
    else {
      await expect(cell, "a touch screen shows that the hour can be tapped").toHaveText("+ Book");
      expect((await cell.boundingBox())!.height, "the touch cell clears the 44px floor").toBeGreaterThanOrEqual(44);
      await cell.tap();
    }
  } else {
    // 3:00 PM to 3:45 PM: a 45-minute range, so the drawer chooses the 45-minute service (a tap would keep the first).
    expected = "15:00"; expectedService = seeded.longServiceId;
    const cell = page.getByRole("button", { name: `Find an opening with ${member.displayName} on ${date} from 3:00 PM`, exact: true });
    await cell.scrollIntoViewIfNeeded();
    const box = (await cell.boundingBox())!;
    const x = box.x + box.width / 2, top = box.y + 2;
    if (gesture === "mouse-drag") {
      await page.mouse.move(x, top);
      await page.mouse.down();
      await page.mouse.move(x, top + 35, { steps: 5 });
      await page.mouse.up();
    } else {
      await touchDrag(page, x, top, top + 35);
    }
  }

  const book = page.getByRole("dialog", { name: "Appointment booking" });
  await expect(book.getByRole("heading", { name: "Book appointment" })).toBeVisible();
  await expect(book).toContainText(`${member.displayName} · ${date} · ${expected}`);
  await expect(book.getByRole("combobox", { name: "Service", exact: true })).toHaveValue(expectedService);
  await page.screenshot({ path: testInfo.outputPath(`desk-booking-${device}-${gesture}.png`), fullPage: true });
  await book.getByRole("button", { name: "Check selected time" }).click();
  // The dragged range's end is the service it chose: 3:00 PM for 45 minutes, so to 3:45 PM.
  if (expectedService === seeded.longServiceId) await expect(book).toContainText(/ · 45 min · /);
  await book.getByRole("textbox", { name: "Find an existing client" }).fill("Rowan-Santiago");
  await book.getByRole("button", { name: "Find client", exact: true }).click();
  await book.getByRole("button", { name: new RegExp(`^${LONG_NAME}`) }).click();
  await book.getByRole("button", { name: `Book appointment for ${LONG_NAME}` }).click();

  // The existing command booked it; the server re-checked the time and the receptionist's access.
  const booked = async () => sql<{ id: string; local_time: string; local_end: string; client_id: string; service_id: string }>(
    `select a.id, a.client_id, a.service_id, to_char(a.starts_at at time zone s.timezone, 'HH24:MI') as local_time,
            to_char(a.ends_at at time zone s.timezone, 'HH24:MI') as local_end
       from public.appointments a join public.studios s on s.id = a.studio_id
      where a.studio_id = $1 and a.practitioner_id = $2 and a.created_by_receptionist_id is not null`,
    [studio.studioId, member.practitionerId]);
  await expect.poll(async () => (await booked()).map(r => r.local_time)).toEqual([expected]);
  const [row] = await booked();
  expect(row.client_id).toBe(seeded.clientId);
  // The end the receptionist chose: a drag's length picks the service (3:00-3:45 PM picks the 45-minute one); a tap keeps the first service.
  expect(row.service_id).toBe(expectedService);
  const [{ minutes }] = await sql<{ minutes: number }>("select default_duration_minutes as minutes from public.services where id = $1", [expectedService]);
  const [h0, m0] = expected.split(":").map(Number);
  const endMinutes = h0 * 60 + m0 + minutes;
  expect(row.local_end, "the booked end").toBe(`${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`);
  if (gesture === "mouse-drag" || gesture === "touch-drag") expect(row.local_end).toBe("15:45");
  const added = page.getByRole("button", { name: new RegExp(`${LONG_NAME} · .* · ${member.displayName}`) });
  await expect(added).toBeVisible();
  await expect(added.locator("[data-practitioner-color]").first()).toHaveAttribute("data-practitioner-color", "teal");

  // Masked on screen.
  await added.click();
  const details = page.getByRole("dialog", { name: "Appointment details" });
  await expect(details).toContainText("•••0147");
  await expect(details).not.toContainText(seeded.email);
  await expect(details).not.toContainText(seeded.phone);
  await page.screenshot({ path: testInfo.outputPath(`desk-booked-${device}-${gesture}.png`), fullPage: true });

  // Masked in every response the browser received, not only on screen.
  const bodies = await responses();
  expect(bodies.some(body => body.includes(LONG_NAME)), "the captured responses are the desk's").toBe(true);
  // The grid's own read of the server's starts is among them, so the no-contact check below covers it too.
  expect(bodies.some(body => body.includes('"localTime"')), "the grid's openings read was captured").toBe(true);
  for (const secret of [seeded.email, seeded.phone, seeded.phone.slice(1)]) {
    expect(bodies.filter(body => body.includes(secret)), `no desk response carries ${secret}`).toEqual([]);
  }

  // Owner parity: the owner's own Calendar shows the same appointment, practitioner, client and time.
  // The owner's appointment page shows times in the viewer's own timezone (components/formatted-date-time.tsx), so the owner sits in the studio's.
  // The owner sits at a desktop (the device options a phone/iPad test sets would otherwise carry into this context and render the owner's
  // mobile Day instead of the Calendar grid).
  const { defaultBrowserType: _desktopEngine, ...DESKTOP } = devices["Desktop Chrome"];
  void _desktopEngine;
  const ownerContext = await browser.newContext({ ...DESKTOP, timezoneId: await getStudioTimezone(studio.studioId) });
  try {
    const owner = await ownerContext.newPage();
    await loginAsOwner(owner, studio);
    await owner.goto(`/calendar/${row.id}`);
    await expect(owner.getByText(LONG_NAME).first()).toBeVisible();
    await expect(owner.getByText(member.displayName).first()).toBeVisible();
    const [hh, mm] = expected.split(":").map(Number);
    await expect(owner.locator("body")).toContainText(new RegExp(`${hh % 12 || 12}:${String(mm).padStart(2, "0")}\\s*${hh < 12 ? "AM" : "PM"}`, "i"));
    // The owner's Calendar grid itself, in that day's column: the desk's booking at its own time (the owner's own visit for this client sits
    // at a different time, so this cannot pass on it).
    await owner.goto(`/calendar?day=${date}`);
    const dayColumn = owner.locator(`[data-testid="week-day-column"][data-date="${date}"], [data-testid="team-day-column"][data-practitioner-id="${member.practitionerId}"]`).first();
    const ownerCard = dayColumn.locator(`button[title*="${LONG_NAME}"][title*=" · ${expected} · "]`);
    await expect(ownerCard).toHaveCount(1);
    await expect(ownerCard).toBeVisible();
    await ownerCard.scrollIntoViewIfNeeded();
    await owner.screenshot({ path: testInfo.outputPath(`owner-calendar-${device}-${gesture}.png`), fullPage: true });
  } finally {
    await ownerContext.close();
  }
}

test("desktop: tap a time cell, book, owner sees it", async ({ page, browser }, testInfo) => {
  await deskJourney(page, browser, testInfo, "desktop", "tap");
});
test("desktop: drag a range with the mouse, book, owner sees it", async ({ page, browser }, testInfo) => {
  await deskJourney(page, browser, testInfo, "desktop", "mouse-drag");
});
test("desktop: click the start right after a short visit, under the visit's drawn card", async ({ page }, testInfo) => {
  await tapRightAfterShortVisit(page, testInfo, "desktop");
});
test("desktop: a day opening at 9:30 offers 9:30, 10:30 and the start after a booking; book 10:30, owner sees it", async ({ page, browser }, testInfo) => {
  await deskJourney(page, browser, testInfo, "desktop", "tap-0930-opening");
});
test.describe("emulated phone", () => {
  test.use({ ...EMULATED_PHONE });
  test("emulated phone: tap an hour cell, book, owner sees it", async ({ page, browser }, testInfo) => {
    await deskJourney(page, browser, testInfo, "emulated-phone", "tap");
  });
  test("emulated phone: tap an hour cell right after a short visit, under the visit's drawn card", async ({ page }, testInfo) => {
    await tapRightAfterShortVisit(page, testInfo, "emulated-phone");
  });
  test("emulated phone: long-press and drag with a finger, book, owner sees it", async ({ page, browser, browserName }, testInfo) => {
    test.skip(browserName !== "chromium", "the finger drag is driven through Chromium's DevTools touch input");
    await deskJourney(page, browser, testInfo, "emulated-phone", "touch-drag");
  });
  test("emulated phone: a finger swipe scrolls the grid and books nothing", async ({ page, browserName }, testInfo) => {
    test.skip(browserName !== "chromium", "the swipe is driven through Chromium's DevTools touch input");
    await swipeScrolls(page, testInfo, "emulated-phone");
  });
});
test.describe("emulated iPad", () => {
  test.use({ ...EMULATED_IPAD });
  test("emulated iPad: tap an hour cell, book, owner sees it", async ({ page, browser }, testInfo) => {
    await deskJourney(page, browser, testInfo, "emulated-ipad", "tap");
  });
  test("emulated iPad: tap an hour cell right after a short visit, under the visit's drawn card", async ({ page }, testInfo) => {
    await tapRightAfterShortVisit(page, testInfo, "emulated-ipad");
  });
  test("emulated iPad: long-press and drag with a finger, book, owner sees it", async ({ page, browser, browserName }, testInfo) => {
    test.skip(browserName !== "chromium", "the finger drag is driven through Chromium's DevTools touch input");
    await deskJourney(page, browser, testInfo, "emulated-ipad", "touch-drag");
  });
  test("emulated iPad: a finger swipe scrolls the grid and books nothing", async ({ page, browserName }, testInfo) => {
    test.skip(browserName !== "chromium", "the swipe is driven through Chromium's DevTools touch input");
    await swipeScrolls(page, testInfo, "emulated-ipad");
  });
});
