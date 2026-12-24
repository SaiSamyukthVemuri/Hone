import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eActiveCardOnFile,
  seedE2eDashboardClient,
  seedE2eTodayAppointment,
  sql,
  type E2eSeed,
  seedE2eCardOnFileCapability,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { openVisit } from "./helpers/today-row";
const T = 30_000;
function row(page: Page, clientName: string): Locator {
  return page.locator("li").filter({ hasText: clientName }).first();
}
async function openDashboard(page: Page) {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Today" })).toBeVisible({
    timeout: T,
  });
}
async function seedRow(
  seed: E2eSeed,
  opts: {
    label: string;
    startsMinutesFromNow: number;
    endsMinutesFromNow: number;
    status?: "confirmed" | "completed" | "cancelled" | "no_show";
    withService?: boolean;
    withEmail?: boolean;
  },
) {
  const client = await seedE2eDashboardClient(seed, {
    label: opts.label,
    withEmail: opts.withEmail,
  });
  const { appointmentId } = await seedE2eTodayAppointment(seed, {
    clientId: client.clientId,
    startsMinutesFromNow: opts.startsMinutesFromNow,
    endsMinutesFromNow: opts.endsMinutesFromNow,
    status: opts.status,
    withService: opts.withService,
  });
  return { ...client, appointmentId };
}
test.describe("Today row: current client, card status, one-tap actions", () => {
  test("the client in the room NOW is highlighted, and nobody else is", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const inRoom = await seedRow(seed, {
      label: "Now Client",
      startsMinutesFromNow: -20,
      endsMinutesFromNow: 40,
    });
    const later = await seedRow(seed, {
      label: "Later Client",
      startsMinutesFromNow: 120,
      endsMinutesFromNow: 180,
    });
    const noShow = await seedRow(seed, {
      label: "Noshow Client",
      startsMinutesFromNow: -20,
      endsMinutesFromNow: 40,
      status: "no_show",
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await test.step("the current appointment carries the Current pill", async () => {
      await expect(
        row(page, inRoom.name).getByTestId("today-current-pill"),
      ).toBeVisible({ timeout: T });
      await expect(
        row(page, inRoom.name).getByTestId("today-current-row"),
      ).toHaveCount(1);
    });
    await test.step("a future appointment is NOT current", async () => {
      await expect(
        row(page, later.name).getByTestId("today-current-pill"),
      ).toHaveCount(0);
    });
    await test.step("a NO-SHOW inside the interval is NOT current", async () => {
      await expect(
        row(page, noShow.name).getByTestId("today-current-pill"),
      ).toHaveCount(0);
    });
    await test.step("exactly ONE row is current on this non-overlapping schedule", async () => {
      await expect(page.getByTestId("today-current-pill")).toHaveCount(1);
    });
  });
  test("a COMPLETED visit that still spans now is not the client in the room", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const finishedEarly = await seedRow(seed, {
      label: "Finished Client",
      startsMinutesFromNow: -20,
      endsMinutesFromNow: 40,
      status: "completed",
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(
      row(page, finishedEarly.name).getByTestId("today-current-pill"),
    ).toHaveCount(0);
    await expect(page.getByTestId("today-current-pill")).toHaveCount(0);
  });
  test("Notes in the opened visit goes straight to the existing consultation writer", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const consult = await seedRow(seed, {
      label: "Consult Client",
      startsMinutesFromNow: -10,
      endsMinutesFromNow: 50,
      withService: true,
    });
    const other = await seedRow(seed, {
      label: "Other Client",
      startsMinutesFromNow: 90,
      endsMinutesFromNow: 150,
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const consultAction = row(page, consult.name).getByTestId(
      "today-consultation-notes",
    );
    await expect(consultAction).toHaveText("Notes", {
      timeout: T,
    });
    await expect(
      row(page, other.name).getByTestId("today-consultation-notes"),
    ).toHaveText("Notes");
    await openVisit(row(page, consult.name), T);
    await consultAction.click();
    await expect(page).toHaveURL(
      new RegExp(`/clients/${consult.clientId}\\?tab=notes`),
      { timeout: T },
    );
    await expect(
      page.getByRole("heading", { name: /consultation/i }).first(),
    ).toBeVisible({ timeout: T });
  });
  test("card status is truthful: on file / no card / wrong-mode is NOT on file", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eCardOnFileCapability(seed);
    const withCard = await seedRow(seed, {
      label: "Hascard Client",
      startsMinutesFromNow: 60,
      endsMinutesFromNow: 120,
    });
    const withoutCard = await seedRow(seed, {
      label: "Nocard Client",
      startsMinutesFromNow: 180,
      endsMinutesFromNow: 240,
    });
    const wrongMode = await seedRow(seed, {
      label: "Wrongmode Client",
      startsMinutesFromNow: 300,
      endsMinutesFromNow: 360,
    });
    await seedE2eActiveCardOnFile(seed, withCard.clientId);
    await seedE2eActiveCardOnFile(seed, wrongMode.clientId, { livemode: true });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await test.step("an active current-mode card reads Card on file", async () => {
      await expect(
        row(page, withCard.name).getByTestId("today-card-status"),
      ).toHaveAttribute("data-card-status", "card_on_file", { timeout: T });
      await expect(
        row(page, withCard.name).getByTestId("today-card-status"),
      ).toHaveText(/card on file/i);
    });
    await test.step("a client with no card reads No card", async () => {
      await expect(
        row(page, withoutCard.name).getByTestId("today-card-status"),
      ).toHaveAttribute("data-card-status", "no_card");
    });
    await test.step("a WRONG-MODE card never reads Card on file", async () => {
      const pill = row(page, wrongMode.name).getByTestId("today-card-status");
      await expect(pill).toHaveAttribute("data-card-status", "no_card");
      await expect(pill).not.toHaveText(/card on file/i);
    });
  });
  test("one client, two appointments today: both rows agree, from one lookup", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eCardOnFileCapability(seed);
    const client = await seedRow(seed, {
      label: "Twice Client",
      startsMinutesFromNow: 60,
      endsMinutesFromNow: 120,
    });
    await seedE2eTodayAppointment(seed, {
      clientId: client.clientId,
      startsMinutesFromNow: 200,
      endsMinutesFromNow: 260,
    });
    await seedE2eActiveCardOnFile(seed, client.clientId);
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const pills = page
      .locator("li")
      .filter({ hasText: client.name })
      .getByTestId("today-card-status");
    await expect(pills).toHaveCount(2, { timeout: T });
    for (const pill of await pills.all()) {
      await expect(pill).toHaveAttribute("data-card-status", "card_on_file");
    }
  });
  test("the portal-link reminder appears only where it is useful, and really sends", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eCardOnFileCapability(seed);
    const noCard = await seedRow(seed, {
      label: "Nudge Client",
      startsMinutesFromNow: 60,
      endsMinutesFromNow: 120,
    });
    const hasCard = await seedRow(seed, {
      label: "Cardholder Client",
      startsMinutesFromNow: 180,
      endsMinutesFromNow: 240,
    });
    const noEmail = await seedRow(seed, {
      label: "Noemail Client",
      startsMinutesFromNow: 300,
      endsMinutesFromNow: 360,
      withEmail: false,
    });
    await seedE2eActiveCardOnFile(seed, hasCard.clientId);
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const sendButton = row(page, noCard.name).getByTestId(
      "today-send-portal-link",
    );
    await test.step("no card + email → visible and enabled", async () => {
      await openVisit(row(page, noCard.name));
      await expect(sendButton).toBeVisible({ timeout: T });
      await expect(sendButton).toBeEnabled();
      await expect(sendButton).toHaveText("Send portal link");
      await expect(sendButton).not.toHaveText(/card reminder/i);
    });
    await test.step("a client who ALREADY has a card is never chased", async () => {
      await expect(
        row(page, hasCard.name).getByTestId("today-send-portal-link"),
      ).toHaveCount(0);
    });
    await test.step("no email on file → present but disabled, and it says why", async () => {
      const disabled = row(page, noEmail.name).getByTestId(
        "today-send-portal-link",
      );
      await expect(disabled).toBeDisabled();
      await expect(row(page, noEmail.name)).toContainText("No email on file");
    });
    await test.step("clicking drives the REAL existing portal-link authority", async () => {
      await sendButton.click();
      await expect
        .poll(
          async () =>
            (
              await sql<{ n: string }>(
                `select count(*)::text as n
                   from public.client_portal_magic_links
                  where studio_id = $1 and client_id = $2`,
                [seed.studioId, noCard.clientId],
              )
            )[0]!.n,
          { timeout: T },
        )
        .toBe("1");
      await expect(row(page, noCard.name)).not.toContainText("/portal/verify/");
      const rowText = (await row(page, noCard.name).innerText()).toLowerCase();
      expect(rowText).not.toMatch(/pm_|cus_|seti_|acct_/);
    });
  });
});
test.describe("iPhone profile", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("at 390px the highlight, the card status and the actions all survive", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eCardOnFileCapability(seed);
    const inRoom = await seedRow(seed, {
      label: "Mobile Now",
      startsMinutesFromNow: -15,
      endsMinutesFromNow: 45,
      withService: true,
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const target = row(page, inRoom.name);
    await expect(target.getByTestId("today-current-pill")).toBeVisible({
      timeout: T,
    });
    await openVisit(target, T);
    await expect(target.getByTestId("today-card-status")).toBeVisible();
    await expect(target.getByTestId("today-card-status")).toHaveText(
      /no card/i,
    );
    await test.step("the page does not scroll horizontally", async () => {
      const { scroll, client } = await page.evaluate(() => {
        const d = document.documentElement;
        return { scroll: d.scrollWidth, client: d.clientWidth };
      });
      expect(
        scroll,
        `no horizontal overflow (scrollWidth ${scroll} vs clientWidth ${client})`,
      ).toBeLessThanOrEqual(client);
    });
    await test.step("the new tap controls are real 44px targets", async () => {
      for (const testId of ["today-consultation-notes", "today-send-portal-link"]) {
        const box = await target.getByTestId(testId).boundingBox();
        expect(box, `${testId} must be laid out`).not.toBeNull();
        expect(box!.height, `${testId} height`).toBeGreaterThanOrEqual(44);
        expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      }
    });
    await test.step("the actions WRAP below the content instead of colliding with it", async () => {
      const name = target.locator("span").filter({ hasText: inRoom.name }).first();
      const nameBox = await name.boundingBox();
      const actionBox = await target
        .getByTestId("today-consultation-notes")
        .boundingBox();
      expect(nameBox).not.toBeNull();
      expect(actionBox).not.toBeNull();
      expect(actionBox!.y).toBeGreaterThanOrEqual(nameBox!.y);
    });
  });
});
test.describe("a full day beside Needs attention", () => {
  const LENGTH = 35;
  // Sixteen visits, one every 40 minutes: four no-shows, three that are over and wait for checkout, the one going on now, then eight more.
  async function seedFullDay(seed: E2eSeed) {
    const visits = [];
    for (let i = 0; i < 16; i++) {
      const startsMinutesFromNow = -300 + i * 40;
      visits.push(await seedRow(seed, {
        label: `Visit ${i}`,
        startsMinutesFromNow,
        endsMinutesFromNow: startsMinutesFromNow + LENGTH,
        status: i < 4 ? "no_show" : "confirmed",
      }));
    }
    return { visits, byTime: visits.map((visit) => visit.appointmentId), first: visits[0]!, due: visits[6]!, now: visits[7]!, next: visits[8]! };
  }
  const visitRow = (page: Page, visit: { appointmentId: string }) => page.locator(`#appointment-${visit.appointmentId}`);
  const todayList = (page: Page) => page.getByTestId("today-list");
  const inList = (page: Page, visit: { appointmentId: string }) => visitRow(page, visit).evaluate((row) => {
    const list = document.querySelector('[data-testid="today-list"]')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return { top: Math.round(box.top - list.top), whole: box.top >= list.top - 1 && box.bottom <= list.bottom + 1 };
  });
  const listScroll = (page: Page) => todayList(page).evaluate((list) => ({ top: Math.round(list.scrollTop), scrolls: list.scrollHeight > list.clientHeight + 1 }));
  const orderOnPage = (page: Page) => page.locator('[id^="appointment-"]').evaluateAll((rows) => rows.map((row) => row.id.replace("appointment-", "")));

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test("both panels are equally high, every visit stands in the order of the clock, and the list opens around now", async ({ page }) => {
      const seed = await seedE2eStudio();
      const { visits, byTime, first, due, now, next } = await seedFullDay(seed);
      await loginAsOwner(page, seed);
      await openDashboard(page);
      await expect(visitRow(page, now)).toBeVisible({ timeout: T });

      await test.step("equal panels, one scrolling list, no page jump", async () => {
        const today = (await page.locator("#appointments").boundingBox())!;
        const attention = (await page.locator("#needs-attention").boundingBox())!;
        expect(Math.abs(today.height - attention.height)).toBeLessThanOrEqual(1);
        expect(Math.abs(today.y - attention.y)).toBeLessThanOrEqual(1);
        expect(today.height).toBeGreaterThanOrEqual(549);
        expect(today.height).toBeLessThanOrEqual(701);
        expect((await listScroll(page)).scrolls).toBe(true);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      });

      await test.step("without a click: every visit by start time, the visit before now, the present client and the next one in view", async () => {
        expect(await orderOnPage(page)).toEqual(byTime);
        await expect.poll(async () => (await listScroll(page)).top).toBeGreaterThan(0);
        for (const visit of [due, now, next]) await expect.poll(async () => (await inList(page, visit)).whole).toBe(true);
        await expect(visitRow(page, due).getByRole("button", { name: "Checkout", exact: true })).toBeInViewport();
        await expect(visitRow(page, now).getByTestId("today-current-pill")).toBeInViewport();
        await expect(visitRow(page, next).getByTestId("today-next-pill")).toBeInViewport();
        const openVisits = page.locator('[id^="appointment-"][data-open="true"]');
        await expect(openVisits, "only the visit of this moment is open").toHaveCount(1);
        await expect(openVisits).toHaveAttribute("id", `appointment-${now.appointmentId}`);
      });

      await test.step("scrolling up reaches the first visit of the day, and Jump to now brings the present client back", async () => {
        const jump = page.getByTestId("today-jump-to-now");
        await expect(jump).toBeHidden();
        // Closed visits are so low that the present client can still be seen from the first one. Three opened ones push them out.
        const above = visits.slice(0, 3);
        const press = (visit: { appointmentId: string }) => visitRow(page, visit).getByTestId("today-row-toggle").evaluate((button: HTMLElement) => button.click());
        for (const visit of above) await press(visit);
        for (const visit of above) await expect(visitRow(page, visit)).toHaveAttribute("data-open", "true");
        await expect.poll(async () => (await inList(page, now)).whole).toBe(true);
        await todayList(page).evaluate((list) => { list.scrollTop = 0; });
        await expect.poll(async () => (await inList(page, first)).top).toBeGreaterThanOrEqual(-1);
        await expect(visitRow(page, first)).toContainText("No-show");
        await expect(jump).toBeVisible();
        await jump.click();
        await expect.poll(async () => (await inList(page, now)).whole).toBe(true);
        await expect(jump).toBeHidden();
        for (const visit of above) await press(visit);
      });

      await test.step("opening a visit above does not move the visits in view", async () => {
        await visitRow(page, next).evaluate((row) => {
          const list = row.closest('[data-testid="today-list"]')!;
          list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top;
        });
        await expect.poll(async () => (await inList(page, due)).whole).toBe(false);
        const before = await inList(page, next);
        await visitRow(page, due).getByTestId("today-row-toggle").evaluate((button: HTMLElement) => button.click());
        await expect(visitRow(page, due)).toHaveAttribute("data-open", "true");
        await expect.poll(async () => Math.abs((await inList(page, next)).top - before.top)).toBeLessThanOrEqual(1);
      });

      await test.step("back from a chart, the list stands where it was left", async () => {
        const chart = visitRow(page, next).getByRole("link", { name: "Chart", exact: true });
        await chart.scrollIntoViewIfNeeded();
        const before = await inList(page, next);
        await chart.click();
        await page.waitForURL(/\/sessions\/new/, { timeout: T });
        await page.goBack();
        await expect(visitRow(page, next)).toBeVisible({ timeout: T });
        await expect(visitRow(page, due)).toHaveAttribute("data-open", "true");
        await expect.poll(async () => Math.abs((await inList(page, next)).top - before.top)).toBeLessThanOrEqual(2);
      });

      await test.step("Detailed opens the visits and is remembered", async () => {
        const later = visitRow(page, visits[9]!);
        await expect(later).toHaveAttribute("data-open", "false");
        await page.getByTestId("today-view").getByRole("button", { name: "Detailed", exact: true }).click();
        await expect(later).toHaveAttribute("data-open", "true");
        await page.goto("/calendar");
        await page.goto("/dashboard");
        await expect(later).toHaveAttribute("data-open", "true", { timeout: T });
      });

      await test.step("a visit that is completed, and one that becomes a no-show, keep their place", async () => {
        await sql("update public.appointments set status = 'completed' where id = $1", [due.appointmentId]);
        await sql("update public.appointments set status = 'no_show' where id = $1", [now.appointmentId]);
        await page.reload();
        await expect(visitRow(page, due)).toContainText("Completed", { timeout: T });
        await expect(visitRow(page, now)).toContainText("No-show");
        expect(await orderOnPage(page)).toEqual(byTime);
      });
    });
  });

  // The visit of this moment is open. On the lower phone it is higher than the screen, so there its top and its buttons count.
  for (const [width, height, fits] of [[390, 844, true], [375, 667, false]] as const) {
    test.describe(`phone of ${width} by ${height}`, () => {
      test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });
      test(`the page opens with the present client ${fits ? "and the visit before " : ""}on the first screen, and one tap leads to its top`, async ({ page }) => {
        const seed = await seedE2eStudio();
        const { byTime, due, now } = await seedFullDay(seed);
        await loginAsOwner(page, seed);
        await openDashboard(page);
        await expect(visitRow(page, now)).toBeVisible({ timeout: T });
        const onScreen = (visit: { appointmentId: string }) => visitRow(page, visit).evaluate((row) => {
          const box = row.getBoundingClientRect();
          const from = document.querySelector('[data-testid="today-bar"]')!.getBoundingClientRect().bottom;
          return { shows: Math.round(box.bottom - from), starts: box.top >= from - 1 && box.top < window.innerHeight, whole: box.top >= from - 1 && box.bottom <= window.innerHeight + 1 };
        });
        const presentClientIsHere = async () => {
          await expect.poll(async () => (await onScreen(now))[fits ? "whole" : "starts"]).toBe(true);
          for (const step of ["Checkout", "Chart"]) await expect(visitRow(page, now).getByTestId("today-row-actions").getByText(step, { exact: true })).toBeInViewport({ ratio: 1 });
        };
        await expect(visitRow(page, now)).toHaveAttribute("data-open", "true");
        await presentClientIsHere();
        if (fits) expect((await onScreen(due)).shows).toBeGreaterThanOrEqual(20);
        expect(await orderOnPage(page)).toEqual(byTime);
        expect((await listScroll(page)).scrolls).toBe(false);

        const title = page.getByRole("heading", { level: 1 });
        await expect(title).not.toBeInViewport();
        await page.getByTestId("today-back-to-top").tap();
        await expect(title).toBeInViewport();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        const jump = page.getByTestId("today-jump-to-now");
        await expect(jump).toBeVisible();
        await jump.tap();
        await presentClientIsHere();
      });
    });
  }
});
test("a studio with no card-on-file route shows no card UI at all", async ({ page }) => {
  const seed = await seedE2eStudio();
  const client = await seedRow(seed, {
    label: "Nogate Client",
    startsMinutesFromNow: 60,
    endsMinutesFromNow: 120,
  });
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const target = row(page, client.name);
  await expect(target).toBeVisible({ timeout: 20_000 });
  await expect(target.getByTestId("today-card-status")).toHaveCount(0);
  await expect(target.getByTestId("today-send-portal-link")).toHaveCount(0);
  await expect(page.getByText(/card on file|no card|card status unavailable/i)).toHaveCount(0);
  await openVisit(target);
  await expect(target.getByTestId("today-consultation-notes")).toBeVisible();
});
