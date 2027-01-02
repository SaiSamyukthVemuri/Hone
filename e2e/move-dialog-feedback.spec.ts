import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { listMessageIds } from "./helpers/mail";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eClient, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
const T = 20_000;
// Two frames let the input's :hover/:active start its transition; then every finite transition on the element or an ancestor (colour is inherited) is waited out.
const settled = (l: Locator) =>
  l.evaluate(async (el) => {
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
    void getComputedStyle(el).backgroundColor;
    await frame();
    await frame();
    for (let round = 0; round < 20; round++) {
      const moving = document.getAnimations().filter((a) => {
        const effect = a.effect as KeyframeEffect | null;
        if (!effect?.target?.contains(el) || a.playState !== "running") return false;
        return effect.getComputedTiming().endTime !== Infinity;
      });
      if (moving.length === 0) return;
      await Promise.all(moving.map((a) => a.finished.catch(() => undefined)));
    }
    throw new Error("still animating after 20 rounds");
  });
const SLOT = /^\d{1,2}:\d{2} (AM|PM)$/;
const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const ring = (l: Locator) => l.evaluate((e) => getComputedStyle(e).boxShadow);
async function threeStates(page: Page, row: Locator, label: string) {
  await page.mouse.move(1, 1);
  await settled(row);
  const rest = await bg(row);
  await row.hover();
  await settled(row);
  const hover = await bg(row);
  expect(hover, `${label}: hover differs from rest`).not.toBe(rest);
  await page.mouse.down();
  await settled(row);
  const pressed = await bg(row);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  expect(pressed, `${label}: pressed differs from rest`).not.toBe(rest);
  expect(pressed, `${label}: pressed differs from hover`).not.toBe(hover);
  await page.mouse.move(1, 1);
}
async function focusRing(page: Page, row: Locator, label: string) {
  await row.evaluate((e) => (e as HTMLElement).blur());
  const rest = await ring(row);
  await row.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(row, `${label}: reached by keyboard`).toBeFocused();
  expect(await ring(row), `${label}: keyboard focus draws a ring`).not.toBe(rest);
}
type Fixture = { studioId: string; apptId: string; clientEmail: string; mailBefore: string[] };
type Snapshot = { starts_at: string; ends_at: string; status: string; sms: number; sync: number };
const snapshot = async (f: Fixture): Promise<Snapshot> => {
  const [a] = await sql<{ starts_at: string; ends_at: string; status: string }>("select starts_at::text, ends_at::text, status from public.appointments where id = $1", [f.apptId]);
  const [{ n: sms }] = await sql<{ n: string }>("select count(*)::text as n from public.sms_outbound_messages where studio_id = $1", [f.studioId]);
  const [{ n: sync }] = await sql<{ n: string }>("select count(*)::text as n from public.calendar_sync_outbox where studio_id = $1", [f.studioId]);
  return { ...a, sms: Number(sms), sync: Number(sync) };
};
async function setUp(page: Page): Promise<{ f: Fixture; before: Snapshot }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const clientEmail = `move-client-${seed.runId}@harness.local`;
  await sql("update public.clients set email = $2 where id = $1", [clientId, clientEmail]);
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  const serviceId = await getE2eServiceId(seed.studioId);
  const [{ id: apptId }] = await sql<{ id: string }>(
    `with slot as (select ((now() at time zone timezone)::date + 1 + time '13:00') at time zone timezone as starts from public.studios where id = $1)
     insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status)
     select $1, $2, $3, $4, starts, starts + interval '30 minutes', starts + interval '30 minutes', 30, 0, 'confirmed' from slot returning id`,
    [seed.studioId, practitionerId, clientId, serviceId],
  );
  const f: Fixture = { studioId: seed.studioId, apptId, clientEmail, mailBefore: await listMessageIds(clientEmail) };
  await loginAsOwner(page, seed);
  return { f, before: await snapshot(f) };
}
const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Move appointment" });
async function openDialog(page: Page, f: Fixture) {
  await page.goto(`/calendar/${f.apptId}`);
  await page.getByRole("button", { name: "Move appointment", exact: true }).first().click();
  await expect(dialogOf(page)).toBeVisible({ timeout: T });
  await expect(dialogOf(page).getByRole("button", { name: SLOT }).first()).toBeVisible({ timeout: T });
}
async function expectNothingMoved(f: Fixture, before: Snapshot) {
  expect(await snapshot(f), "the appointment's times and status are unchanged and nothing was queued").toEqual(before);
  expect(await listMessageIds(f.clientEmail), "no email reached the client").toEqual(f.mailBefore);
}
async function walk(page: Page) {
  const { f, before } = await setUp(page);
  await openDialog(page, f);
  const d = dialogOf(page);
  const slots = d.getByRole("button", { name: SLOT });
  const available = d.getByRole("button", { name: "Available times" });
  const custom = d.getByRole("button", { name: "Custom time" });
  const idleSlot = slots.nth(1);
  const walked: Array<[string, Locator]> = [
    ["Close", d.getByRole("button", { name: "Close" })],
    ["Custom time (unchosen)", custom],
    ["a time tile (unchosen)", idleSlot],
    ["Keep current time", d.getByRole("button", { name: "Keep current time" })],
  ];
  for (const [label, el] of walked) {
    await el.scrollIntoViewIfNeeded();
    await threeStates(page, el, label);
    await focusRing(page, el, label);
  }
  await expect(available, "the chosen mode is marked, not only coloured").toHaveAttribute("aria-pressed", "true");
  await slots.first().click();
  await expect(slots.first(), "the chosen tile is marked, not only coloured").toHaveAttribute("aria-pressed", "true");
  const confirm = d.getByRole("button", { name: /^Move appointment$/ });
  await expect(confirm).toBeEnabled();
  await confirm.scrollIntoViewIfNeeded();
  await threeStates(page, confirm, "Move appointment (confirm)");
  await focusRing(page, confirm, "Move appointment (confirm)");
  await expect(dialogOf(page), "nothing was moved by the presses: the dialog is still open").toBeVisible();
  await expectNothingMoved(f, before);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
}
test("desktop: the Move appointment dialog's buttons show hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await walk(page);
});
test("390 px: the Move appointment dialog's buttons show hover, pressed and focus, and the page does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walk(page);
});
test.describe("on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the Move appointment dialog's buttons are at least 44px tall where the pointer is coarse", async ({ page }) => {
    const { f, before } = await setUp(page);
    await openDialog(page, f);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch emulation must be in effect").toBe(true);
    const d = dialogOf(page);
    const tall = async (l: Locator, label: string) => {
      await l.scrollIntoViewIfNeeded();
      expect(await l.evaluate((e) => (e as HTMLElement).offsetHeight), `${label}: at least 44px`).toBeGreaterThanOrEqual(44);
    };
    await tall(d.getByRole("button", { name: "Close" }), "Close");
    await tall(d.getByRole("button", { name: "Available times" }), "Available times");
    await tall(d.getByRole("button", { name: "Custom time" }), "Custom time");
    await tall(d.getByRole("button", { name: SLOT }).first(), "a time tile");
    await tall(d.getByRole("button", { name: "Keep current time" }), "Keep current time");
    await d.getByRole("button", { name: SLOT }).first().click();
    await tall(d.getByRole("button", { name: /^Move appointment$/ }), "Move appointment (confirm)");
    await expectNothingMoved(f, before);
  });
});

test.describe("edit an appointment in place", () => {
  type EditFixture = { seed: E2eSeed; apptId: string; clientId: string; clientEmail: string; svc15: string; svc30: string; day: string };

  async function setUp(page: Page): Promise<EditFixture> {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    const clientEmail = `edit-client-${seed.runId}@harness.local`;
    await sql("update public.clients set email = $2 where id = $1", [clientId, clientEmail]);
    const practitionerId = await getOwnerPractitionerId(seed.studioId);
    const [{ id: svc15 }] = await sql<{ id: string }>(
      `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active)
       values ($1, 'Electrolysis 15 min', 15, 3000, true) returning id`,
      [seed.studioId],
    );
    const [{ id: svc30 }] = await sql<{ id: string }>(
      `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active)
       values ($1, 'Electrolysis 30 min', 30, 5000, true) returning id`,
      [seed.studioId],
    );
    for (const s of [svc15, svc30]) {
      await sql(
        `insert into public.service_practitioners (studio_id, service_id, practitioner_id)
         select $1, $2, $3 where not exists (select 1 from public.service_practitioners where service_id = $2 and practitioner_id = $3)`,
        [seed.studioId, s, practitionerId],
      );
    }
    const [{ id: apptId, day }] = await sql<{ id: string; day: string }>(
      `with slot as (select ((now() at time zone timezone)::date + 1 + time '13:00') at time zone timezone as starts,
                            ((now() at time zone timezone)::date + 1)::text as day
                       from public.studios where id = $1)
       insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot, status, notes)
       select $1, $2, $3, $4, starts, starts + interval '15 minutes', starts + interval '15 minutes', 15, 0, 'confirmed', 'Bring water' from slot
       returning id, (select day from slot)`,
      [seed.studioId, practitionerId, clientId, svc15],
    );
    await loginAsOwner(page, seed);
    return { seed, apptId, clientId, clientEmail, svc15, svc30, day };
  }

  const row = async (id: string) =>
    (
      await sql<{ s: string; e: string; d: number; service_id: string; status: string; notes: string | null }>(
        "select to_char(starts_at at time zone (select timezone from public.studios s where s.id = a.studio_id), 'HH24:MI') s, to_char(ends_at at time zone (select timezone from public.studios s where s.id = a.studio_id), 'HH24:MI') e, duration_minutes d, service_id, status, notes from public.appointments a where id = $1",
        [id],
      )
    )[0];
  const editedAudits = async (id: string) =>
    (await sql<{ n: string }>("select count(*)::text n from public.appointment_audit where appointment_id = $1 and action = 'edited'", [id]))[0].n;
  const appointmentsForClient = async (clientId: string) =>
    (await sql<{ n: string }>("select count(*)::text n from public.appointments where client_id = $1", [clientId]))[0].n;

  async function changeTo30(page: Page, price: "shown" | "hidden" = "shown") {
    const dialog = page.getByRole("dialog", { name: "Edit appointment" });
    await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });
    await dialog.getByTestId("edit-service").selectOption({ label: "Electrolysis 30 min" });
    await expect(dialog.getByTestId("edit-summary-length")).toHaveText("30 min");
    await expect(dialog.getByTestId("edit-summary-time")).toHaveText("1:00 PM to 1:30 PM");
    if (price === "shown") await expect(dialog.getByTestId("edit-summary-price")).toHaveText("$50.00");
    else {
      await expect(dialog.getByTestId("edit-summary-price")).toHaveCount(0);
      await expect(dialog).not.toContainText("$");
    }
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toHaveCount(0, { timeout: T });
  }

  async function expectExtendedInPlace(f: EditFixture) {
    await expect.poll(async () => (await row(f.apptId)).d, { timeout: T }).toBe(30);
    const r = await row(f.apptId);
    expect(r).toMatchObject({ s: "13:00", e: "13:30", service_id: f.svc30, status: "confirmed", notes: "Bring water" });
    expect(await appointmentsForClient(f.clientId), "the same appointment, no cancel and rebook").toBe("1");
    expect(await editedAudits(f.apptId)).toBe("1");
  }

  test("appointment details: a 15-minute visit becomes 30 minutes in place, and the client gets no cancel or rebook email", async ({ page }) => {
    const f = await setUp(page);
    const mailBefore = await listMessageIds(f.clientEmail);
    await page.goto(`/calendar/${f.apptId}`);
    await page.getByRole("button", { name: "Edit appointment" }).click();
    const size = page.viewportSize();
    const dialog = page.getByRole("dialog", { name: "Edit appointment" });
    await expect(dialog.getByTestId("edit-service")).toBeFocused({ timeout: T });
    for (const keys of ["Shift+Tab", "Shift+Tab", "Shift+Tab", "Tab", "Tab"]) {
      await page.keyboard.press(keys);
      expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `${keys} stays in the form`).toBe(true);
    }
    await dialog.getByTestId("edit-notes").fill("A note not saved yet");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(dialog.getByTestId("edit-notes")).toHaveValue("A note not saved yet");
    await dialog.getByTestId("edit-notes").fill("Bring water");
    for (const [width, height] of [[1440, 900], [810, 1080], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await expect(dialog.getByRole("button", { name: "Save changes" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`).toBe(true);
    }
    if (size) await page.setViewportSize(size);
    await changeTo30(page);
    await expectExtendedInPlace(f);
    await page.waitForTimeout(1_500);
    expect(await listMessageIds(f.clientEmail), "the studio notice is off by default, so nothing was sent").toEqual(mailBefore);
  });

  test("dashboard: Edit opens the same form from the opened visit", async ({ page }) => {
    const f = await setUp(page);
    await page.goto(`/dashboard?day=${f.day}`);
    await page.getByTestId("today-row-toggle").first().click();
    await page.getByTestId("today-row-details").getByRole("button", { name: "Edit", exact: true }).click();
    await changeTo30(page, "hidden");
    await expectExtendedInPlace(f);
  });

  test("calendar: Edit appointment from the day view, and a second editor sees a clear conflict", async ({ page, browser }) => {
    const f = await setUp(page);
    await page.goto(`/calendar?view=day&day=${f.day}`);
    const clientName = (await sql<{ name: string }>("select name from public.clients where id = $1", [f.clientId]))[0].name;
    await page.getByText(clientName).first().click();
    const preview = page.getByRole("dialog", { name: "Appointment preview" });
    await expect.poll(async () => ((await preview.count()) > 0 ? "preview" : page.url().includes(`/calendar/${f.apptId}`) ? "page" : "none"), { timeout: T }).not.toBe("none");
    await page.getByRole("button", { name: "Edit appointment" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Edit appointment" });
    await expect(dialog.getByTestId("edit-service")).toBeVisible({ timeout: T });

    const other = await browser.newContext();
    const page2 = await other.newPage();
    await loginAsOwner(page2, f.seed);
    await page2.goto(`/calendar/${f.apptId}`);
    await page2.getByRole("button", { name: "Edit appointment" }).click();
    const d2 = page2.getByRole("dialog", { name: "Edit appointment" });
    await expect(d2.getByTestId("edit-notes")).toBeVisible({ timeout: T });
    await d2.getByTestId("edit-notes").fill("Changed by the second editor");
    await d2.getByRole("button", { name: "Save changes" }).click();
    await expect(d2).toHaveCount(0, { timeout: T });
    await other.close();

    await dialog.getByTestId("edit-service").selectOption({ label: "Electrolysis 30 min" });
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByTestId("edit-error")).toContainText("This appointment has changed since this form was opened", { timeout: T });
    expect((await row(f.apptId)).d, "the second save did not overwrite the first").toBe(15);
    await dialog.getByRole("button", { name: "Load the latest details" }).click();
    await expect(dialog.getByTestId("edit-notes")).toHaveValue("Changed by the second editor", { timeout: T });
    await changeTo30(page);
    await expect.poll(async () => (await row(f.apptId)).d, { timeout: T }).toBe(30);
    expect((await row(f.apptId)).notes).toBe("Changed by the second editor");
  });
});
