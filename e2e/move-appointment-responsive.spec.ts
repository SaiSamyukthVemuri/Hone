import {
  test,
  expect,
  type Browser,
  type Page,
  type BrowserContext,
  type Request as PlaywrightRequest,
} from "@playwright/test";
import {
  seedE2eStudio,
  getClientIdByEmail,
  getAppointmentsForClient,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";
import {
  errorEvents,
  eventTexts,
  markSentryEgress,
  readSentryEgress,
  waitForSentryEgress,
} from "./helpers/sentry-egress";

test.describe.configure({ mode: "serial" });

const SLOT = /^\d{1,2}:\d{2} (AM|PM)$/;

const instant = (v: string | Date): number => new Date(v).getTime();

let seed: E2eSeed;
let clientId: string;
let apptId: string;

async function expectNoPageOverflow(page: Page, label: string) {
  const widths = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    widths.scrollWidth,
    `${label}: page must not scroll horizontally (${widths.scrollWidth} vs ${widths.clientWidth})`,
  ).toBeLessThanOrEqual(widths.clientWidth);
}

async function moveOnce(
  page: Page,
  label: string,
  pickLast: boolean,
): Promise<void> {
  const before = await getAppointmentsForClient(seed.studioId, clientId);
  const prev = before.find((a) => a.id === apptId)!;
  expect(prev, `${label}: appointment exists before move`).toBeTruthy();

  await page.goto(`/calendar/${apptId}`);
  const dialog = page.getByRole("dialog", { name: "Move appointment" });

  await page.getByRole("button", { name: "Move appointment" }).click();
  await expect(dialog).toBeVisible();

  const confirm = dialog.getByRole("button", { name: /^Move appointment$/ });
  await expect(confirm).toBeDisabled();

  const slots = dialog.getByRole("button", { name: SLOT });
  await expect(slots.first()).toBeVisible({ timeout: 15_000 });
  const count = await slots.count();
  expect(count, `${label}: at least one available time`).toBeGreaterThan(0);

  if (label === "mobile") {
    await expectNoPageOverflow(page, "mobile move sheet open");
  }

  await (pickLast ? slots.nth(count - 1) : slots.first()).click();
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(dialog).toHaveCount(0, { timeout: 15_000 });

  const after = await getAppointmentsForClient(seed.studioId, clientId);
  expect(after, `${label}: still exactly one appointment (no cancel+rebook)`).toHaveLength(
    before.length,
  );
  const moved = after.find((a) => a.id === apptId)!;
  expect(moved, `${label}: same appointment id preserved`).toBeTruthy();
  expect(moved.status, `${label}: still confirmed`).toBe("confirmed");
  expect(instant(moved.starts_at), `${label}: start time changed`).not.toBe(
    instant(prev.starts_at),
  );
}

async function ctxPage(
  browser: Browser,
  viewport: { width: number; height: number },
  touch: boolean,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport,
    hasTouch: touch,
    ...(touch ? { deviceScaleFactor: 2 } : {}),
  });
  const page = await ctx.newPage();
  await loginAsOwner(page, seed);
  return { ctx, page };
}

test("move appointment: shared responsive workflow preserves the same record", async ({
  browser,
}) => {
  await test.step("seed studio + book one confirmed appointment", async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    seed = await seedE2eStudio();
    await bookAppointment(page, seed);
    clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
    const appts = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appts).toHaveLength(1);
    expect(appts[0].status).toBe("confirmed");
    apptId = appts[0].id;
    await ctx.close();
  });

  await test.step("desktop: move via the appointment detail page", async () => {
    const { ctx, page } = await ctxPage(browser, { width: 1280, height: 800 }, false);
    await moveOnce(page, "desktop", /* pickLast */ true);
    await ctx.close();
  });

  await test.step("mobile: move via the bottom-sheet dialog", async () => {
    const { ctx, page } = await ctxPage(browser, { width: 390, height: 844 }, true);
    await moveOnce(page, "mobile", /* pickLast */ false);
    await ctx.close();
  });

  await test.step("tablet: move via the centered dialog", async () => {
    const { ctx, page } = await ctxPage(browser, { width: 820, height: 1180 }, true);
    await moveOnce(page, "tablet", /* pickLast */ true);
    await ctx.close();
  });

  await test.step("a11y: modal role + Escape-when-idle closes without moving", async () => {
    const { ctx, page } = await ctxPage(browser, { width: 1280, height: 800 }, false);
    const before = await getAppointmentsForClient(seed.studioId, clientId);
    const prevStart = before.find((a) => a.id === apptId)!.starts_at;

    await page.goto(`/calendar/${apptId}`);
    const dialog = page.getByRole("dialog", { name: "Move appointment" });
    await page.getByRole("button", { name: "Move appointment" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    const after = await getAppointmentsForClient(seed.studioId, clientId);
    expect(after).toHaveLength(before.length);
    expect(instant(after.find((a) => a.id === apptId)!.starts_at)).toBe(instant(prevStart));
    await ctx.close();
  });
});

test("move appointment: a read of available times lost in transit stays in the dialog", async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const tunnelInFlight = new Set<PlaywrightRequest>();
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/monitoring") tunnelInFlight.add(r);
  });
  page.on("requestfinished", (r) => tunnelInFlight.delete(r));
  page.on("requestfailed", (r) => tunnelInFlight.delete(r));
  const own = await seedE2eStudio();
  await bookAppointment(page, own);
  const ownClientId = (await getClientIdByEmail(own.studioId, own.clientEmail))!;
  const [appt] = await getAppointmentsForClient(own.studioId, ownClientId);
  expect(appt?.status).toBe("confirmed");

  await loginAsOwner(page, own);
  const uncaught: string[] = [];
  page.on("pageerror", (e) => uncaught.push(`${e.name}: ${e.message}`));
  await page.goto(`/calendar/${appt.id}`);

  let lost = 0;
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (
      lost === 0 &&
      req.method() === "POST" &&
      req.headers()["next-action"] &&
      (req.postData() ?? "").includes("localDate")
    ) {
      lost += 1;
      return route.abort("failed");
    }
    return route.fallback();
  });

  const since = markSentryEgress();
  await page.getByRole("button", { name: "Move appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "Move appointment" });
  await expect(dialog).toBeVisible();
  await expect.poll(() => lost, { message: "the read of available times was never sent" }).toBe(1);

  await expect(dialog.getByText("Could not load available times.")).toBeVisible();
  await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
  expect(uncaught).toEqual([]);

  await page.evaluate(() => {
    void Promise.reject(new Error("calendar move capture probe"));
  });
  await waitForSentryEgress(
    (records) =>
      errorEvents(records).some(({ item }) => eventTexts(item).includes("calendar move capture probe"))
        ? true
        : undefined,
    { since },
  );
  await expect.poll(() => tunnelInFlight.size, { message: "a report is still in flight" }).toBe(0);
  const reported = errorEvents(readSentryEgress(since)).flatMap(({ item }) => eventTexts(item));
  expect(reported.filter((text) => /Failed to fetch/.test(text))).toEqual([]);

  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("button", { name: SLOT }).first()).toBeVisible({ timeout: 15_000 });
  await ctx.close();
});
