import { expect, test } from "@playwright/test";
import { signInAsDesk } from "./helpers/desk";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import {
  getE2eServiceId,
  seedE2eDashboardClient,
  seedE2eDashboardMemoryClient,
  seedE2eMember,
  seedE2eStudio,
  seedE2eTodayAppointment,
  seedPinnedNote,
  sql,
} from "./helpers/seed";
import { openVisit } from "./helpers/today-row";
const T = 20_000;
test("visit card: one action row and one row of links, yellow pins, blue reminder, last visit details open on request", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { clientId, appointmentId } = await seedE2eDashboardMemoryClient(studio, {
    cautionNote: "Avoid the jawline",
    nextVisitNote: "Lower the energy one step",
  });
  await seedPinnedNote(studio.studioId, clientId, "Prefers the 2pm slot");
  await sql("update public.appointments set starts_at = now() - interval '20 minutes', ends_at = now() + interval '25 minutes' where id = $1", [appointmentId]);
  await loginAsOwner(page, studio);
  await page.goto("/dashboard");
  const row = page.locator(`#appointment-${appointmentId}`);
  await expect(row).toBeVisible({ timeout: T });
  await test.step("4. the last visit's details stay collapsed until opened", async () => {
    await openVisit(row);
    const toggle = row.getByTestId("dashboard-memory-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout: T });
    await toggle.click();
    await expect(row.getByTestId("dashboard-memory-full")).toContainText("27.12 MHz", { timeout: T });
  });
  await test.step("1. the due steps are one row, every other link one group in the opened visit, all of one size", async () => {
    const links = row.getByTestId("today-row-details").getByRole("group", { name: "Visit links" });
    const heights: number[] = [];
    const fonts: string[] = [];
    for (const [group, names] of [
      [row.getByTestId("today-row-actions"), ["Checkout", "Chart"]],
      [links, ["Rebook", "Notes"]],
    ] as const) {
      await expect(group).toHaveCount(1);
      const g = (await group.boundingBox())!;
      for (const name of names) {
        const el = group.getByRole(name === "Checkout" ? "button" : "link", { name, exact: true });
        await expect(el, name).toBeVisible();
        const b = (await el.boundingBox())!;
        heights.push(Math.round(b.height));
        expect(b.x).toBeGreaterThanOrEqual(g.x - 1);
        expect(b.x + b.width).toBeLessThanOrEqual(g.x + g.width + 1);
        expect(b.y).toBeGreaterThanOrEqual(g.y - 1);
        expect(b.y + b.height).toBeLessThanOrEqual(g.y + g.height + 1);
      }
      fonts.push(...(await group.locator("a, button").evaluateAll(els => els.map(e => getComputedStyle(e).fontSize))));
    }
    expect(new Set(heights).size, `all action heights equal: ${heights}`).toBe(1);
    expect(new Set(fonts).size, `all action font sizes equal: ${fonts}`).toBe(1);
    await expect(row.getByTestId("today-consultation-notes")).toHaveCount(1);
    await expect(links.getByTestId("today-consultation-notes")).toHaveCount(1);
    const originalViewport = page.viewportSize();
    for (const [width, height] of [[375, 667], [390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      const boxes = await links.getByRole("link").evaluateAll(elements => elements.map(element => {
        const { x, y, right, bottom, height } = element.getBoundingClientRect();
        return { x, y, right, bottom, height };
      }));
      for (const [index, box] of boxes.entries()) {
        const finePointer = await page.evaluate(() => matchMedia("(pointer: fine)").matches);
        expect(box.height).toBeGreaterThanOrEqual(finePointer ? 32 : 44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        for (const other of boxes.slice(index + 1)) {
          expect(box.right <= other.x || other.right <= box.x || box.bottom <= other.y || other.bottom <= box.y).toBe(true);
        }
      }
    }
    if (originalViewport) await page.setViewportSize(originalViewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
  await test.step("2 + 3. pinned note is yellow, the reminder is its own blue box", async () => {
    const reminder = row.getByTestId("dashboard-prep-remember");
    await expect(reminder).toContainText("From last visit, for this visit");
    await expect(reminder).toContainText("Lower the energy one step");
    await expect(reminder).toHaveClass(/bg-blue-50/);
    await expect(reminder).not.toHaveClass(/amber|yellow/);
    const pinned = row.getByText("Prefers the 2pm slot").first().locator("xpath=ancestor::section[contains(@class,'bg-amber-50')][1]");
    await expect(pinned).toHaveCount(1);
    await expect(pinned).not.toHaveClass(/blue/);
    await expect(row.getByRole("button", { name: /^Add pinned note for / })).toBeVisible();
    await expect(row.getByRole("button", { name: /^Edit pinned note for / })).toBeVisible();
    expect(await reminder.evaluate((e, p) => e.contains(p), await pinned.elementHandle())).toBe(false);
  });
});
test("Checkout is owner-only: the owner sees it on the visit card, a signed-in practitioner sees the same card without it", async ({ page, browser, baseURL }) => {
  const studio = await seedE2eStudio();
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.services set price_cents = 9000 where id = $1 and studio_id = $2", [serviceId, studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1, 'CA', 'cad', 'operator', 'synthetic owner-only checkout')`,
    [studio.studioId],
  );
  const { clientId } = await seedE2eDashboardClient(studio, { label: "Owner only" });
  const member = await seedE2eMember(studio);
  const { appointmentId } = await seedE2eTodayAppointment(studio, {
    clientId,
    startsMinutesFromNow: -20,
    endsMinutesFromNow: 25,
    withService: true,
  });
  await sql("update public.appointments set practitioner_id = $2 where id = $1", [appointmentId, member.practitionerId]);
  await test.step("the owner sees Check out on the card", async () => {
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    const row = page.locator(`#appointment-${appointmentId}`);
    await openVisit(row, T);
    await expect(row.getByTestId("today-rebook")).toBeVisible();
    await expect(row.getByRole("button", { name: "Checkout", exact: true })).toHaveCount(1);
    await expect(row.getByTestId("today-row-actions").getByTestId("today-chart"), "a colleague's chart is not offered on the closed visit").toHaveCount(0);
    await expect(row.getByRole("group", { name: "Visit links" }).getByTestId("today-chart")).toBeVisible();
  });
  await test.step("a signed-in practitioner sees the same visit card with NO Check out", async () => {
    const context = await browser.newContext({ baseURL: baseURL ?? undefined, viewport: page.viewportSize() ?? undefined });
    try {
      const memberPage = await context.newPage();
      await loginByMagicLink(memberPage, member.email);
      await memberPage.goto("/dashboard");
      const row = memberPage.locator(`#appointment-${appointmentId}`);
      await openVisit(row, T);
      await expect(row.getByTestId("today-rebook")).toBeVisible();
      await expect(row.getByTestId("today-chart")).toBeVisible();
      await expect(row.getByRole("button", { name: /^Check ?out$/i })).toHaveCount(0);
      await expect(row.getByRole("button", { name: "Mark completed", exact: true })).toHaveCount(0);
      await expect(row.getByText("Available once the appointment has started")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
test("a pinned note saves while the last visit details are still loading, and survives a reload", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { clientId, appointmentId } = await seedE2eDashboardMemoryClient(studio, { cautionNote: null });
  await loginAsOwner(page, studio);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let heldRequests = 0;
  let released = false;
  await page.route("**/dashboard/prep-memory**", async (route) => {
    heldRequests += 1;
    await gate;
    released = true;
    await route.continue();
  });
  await page.goto("/dashboard");
  const row = page.locator(`#appointment-${appointmentId}`);
  await expect(row).toBeVisible({ timeout: T });
  await openVisit(row);
  expect(heldRequests).toBe(0);
  await row.getByTestId("dashboard-memory-toggle").click();
  await expect.poll(() => heldRequests, { timeout: T }).toBeGreaterThan(0);
  await expect(row.getByTestId("dashboard-memory-loading")).toBeVisible();
  const message = "Allergic to adhesive tape.";
  await row.getByRole("button", { name: /^Add pinned note for / }).click();
  const input = row.getByRole("textbox", { name: /^Pinned note for / });
  await input.fill(message);
  await input.press("Enter");
  await expect(input).toBeHidden({ timeout: T });
  await expect(row.getByText("Pinned notes", { exact: true })).toBeVisible({ timeout: T });
  await expect(row.getByText(message, { exact: true })).toBeVisible({ timeout: T });
  expect(released, "the details request must not have been released yet").toBe(false);
  await expect(row.getByTestId("dashboard-memory-loading")).toBeVisible();
  const saved = await sql<{ text: string }>("select text from public.client_pinned_notes where studio_id = $1 and client_id = $2", [studio.studioId, clientId]);
  expect(saved.map((n) => n.text)).toEqual([message]);
  await page.reload();
  await expect(row.getByText(message, { exact: true })).toBeVisible({ timeout: T });
  await openVisit(row);
  const heldBeforeReopen = heldRequests;
  await row.getByTestId("dashboard-memory-toggle").click();
  await expect.poll(() => heldRequests, { timeout: T }).toBeGreaterThan(heldBeforeReopen);
  await expect(row.getByTestId("dashboard-memory-loading")).toBeVisible();
  expect(released).toBe(false);
  release();
  await expect(row.getByTestId("dashboard-memory-full")).toContainText("27.12 MHz", { timeout: T });
  await expect(row.getByText(message, { exact: true })).toBeVisible();
});
test("End of day: a past visit is listed under its client, opens at the right place, and leaves the list once it is resolved", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { clientId, name } = await seedE2eDashboardClient(studio, { label: "End of day" });
  const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId, startsMinutesFromNow: -40, endsMinutesFromNow: -10, withService: true });
  await loginAsOwner(page, studio);
  await page.goto("/dashboard/end-of-day");
  const visit = page.getByTestId("closeout-open").getByTestId("closeout-visit").filter({ hasText: name });
  await expect(visit).toContainText("Not marked completed or no-show", { timeout: T });
  await visit.getByRole("link", { name: /^Open visit/ }).click();
  await expect(page).toHaveURL(new RegExp(`/calendar/${appointmentId}`), { timeout: T });
  await sql("update public.appointments set status = 'no_show' where id = $1", [appointmentId]);
  await page.goto("/dashboard/end-of-day");
  await expect(page.getByTestId("closeout-finished")).toBeVisible({ timeout: T });
  await expect(page.getByTestId("closeout-open")).toHaveCount(0);
  const second = await seedE2eDashboardClient(studio, { label: "End of day, second visit" });
  const treated = await seedE2eTodayAppointment(studio, { clientId: second.clientId, startsMinutesFromNow: -90, endsMinutesFromNow: -60, withService: true, status: "completed" });
  await page.reload();
  const missing = page.getByTestId("closeout-open").getByTestId("closeout-visit").filter({ hasText: second.name });
  await expect(missing).toContainText("Chart missing", { timeout: T });
  await expect(missing.getByRole("link", { name: /^Start chart/ })).toHaveAttribute("href", `/clients/${second.clientId}/sessions/new?appointment_id=${treated.appointmentId}`);
});
test("End of day: another practitioner's visits stay out of a practitioner's own list, and reception cannot open it", async ({ page, browser, baseURL }) => {
  const studio = await seedE2eStudio();
  const { clientId, name } = await seedE2eDashboardClient(studio, { label: "Owner visit" });
  await seedE2eTodayAppointment(studio, { clientId, startsMinutesFromNow: -40, endsMinutesFromNow: -10, withService: true });
  const member = await seedE2eMember(studio);
  await loginByMagicLink(page, member.email);
  await page.goto("/dashboard/end-of-day");
  await expect(page.getByText("No visits on this day")).toBeVisible({ timeout: T });
  await expect(page.getByText(name)).toHaveCount(0);
  await expect(page.getByText("The studio owner checks those", { exact: false })).toBeVisible();
  const context = await browser.newContext({ baseURL: baseURL ?? undefined });
  try {
    const desk = await context.newPage();
    await signInAsDesk(desk, studio);
    await desk.goto("/dashboard/end-of-day");
    await expect(desk).not.toHaveURL(/end-of-day/, { timeout: T });
    await expect(desk.getByText(name)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
