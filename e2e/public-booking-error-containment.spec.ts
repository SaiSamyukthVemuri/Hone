import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio } from "./helpers/seed";
import {
  errorEvents,
  eventTexts,
  markSentryEgress,
  readSentryEgress,
  waitForSentryEgress,
  type EgressMark,
  type EgressRecord,
} from "./helpers/sentry-egress";

const REACT_ELISION = "The specific message is omitted in production builds";

const MPA_ACTION_NOT_FOUND =
  "Failed to find Server Action. This request might be from an older or newer deployment.";

function boundary(page: Page) {
  return page.getByTestId("public-booking-error-boundary");
}

function browserEventsOfType(records: EgressRecord[], type: string) {
  return errorEvents(records).filter(
    (e) =>
      e.item.platform === "javascript" &&
      (e.item.exceptions ?? []).some((x) => x.type === type),
  );
}

function serverEventsCarrying(records: EgressRecord[], text: string) {
  return errorEvents(records).filter(
    (e) => e.item.platform === "node" && eventTexts(e.item).some((t) => t.includes(text)),
  );
}

async function expectReportedOnceFromBrowser(page: Page, since: EgressMark, type: string) {
  await waitForSentryEgress((records) => browserEventsOfType(records, type)[0], { since });
  await page.waitForTimeout(2_000);
  const records = readSentryEgress(since);
  expect(browserEventsOfType(records, type), `${type} reported from the browser`).toHaveLength(1);
  expect(
    errorEvents(records).filter((e) => eventTexts(e.item).some((t) => t.includes(REACT_ELISION))),
    "a server error was reported a second time from the browser",
  ).toEqual([]);
}

async function breakFirstServerAction(
  page: Page,
  how: "drop-connection" | "unrecognised-id",
): Promise<() => { broken: number; status: number | null; notFoundHeader: string | null }> {
  let broken = 0;
  let status: number | null = null;
  let notFoundHeader: string | null = null;
  await page.route("**/book/**", async (route) => {
    const request = route.request();
    const actionId = request.headers()["next-action"];
    if (request.method() !== "POST" || !actionId || broken > 0) {
      return route.continue();
    }
    broken += 1;
    if (how === "drop-connection") return route.abort("connectionreset");
    const staleId = actionId.slice(0, 2) + "f".repeat(actionId.length - 2);
    const response = await route.fetch({
      headers: { ...request.headers(), "next-action": staleId },
    });
    status = response.status();
    notFoundHeader = response.headers()["x-nextjs-action-not-found"] ?? null;
    return route.fulfill({ response });
  });
  return () => ({ broken, status, notFoundHeader });
}

async function chooseNewClient(page: Page) {
  await page.getByRole("button", { name: /new client/i }).first().click();
}

async function expectContainedInBookingBoundary(page: Page) {
  await expect(boundary(page)).toBeVisible({ timeout: 20_000 });
  await expect(
    boundary(page).getByRole("heading", { name: "Booking is unavailable right now", level: 1 }),
  ).toBeVisible();
  await expect(boundary(page).getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload the page" })).toHaveCount(0);

  const contained = await boundary(page).innerText();
  expect(contained).not.toContain(REACT_ELISION);
  expect(contained).not.toMatch(/\bat\s+\w+\s+\(/);
  expect(contained).not.toContain("undefined");
  expect(contained).not.toContain("Reference");
}

async function expectTryAgainRecovers(page: Page, studioName: string) {
  await boundary(page).getByRole("button", { name: "Try again" }).click();
  await expect(boundary(page)).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: studioName, level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /new client/i }).first()).toBeVisible();
}

test.describe("public booking error containment", () => {
  test("a Server Action whose connection drops is contained, reported once, and recovers", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const injected = await breakFirstServerAction(page, "drop-connection");

    await page.goto(`/book/${seed.slug}`);
    await expect(page.getByRole("heading", { name: seed.studioName, level: 1 })).toBeVisible();
    const since = markSentryEgress();
    await chooseNewClient(page);

    await expectContainedInBookingBoundary(page);
    expect(injected().broken, "the injected failure never fired").toBe(1);
    await expectReportedOnceFromBrowser(page, since, "TypeError");

    await expectTryAgainRecovers(page, seed.studioName);
  });

  test("a stale Server Action id after a deploy lands in the same boundary, raises nothing server-side, and recovers", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const injected = await breakFirstServerAction(page, "unrecognised-id");

    await page.goto(`/book/${seed.slug}`);
    await expect(page.getByRole("heading", { name: seed.studioName, level: 1 })).toBeVisible();
    const since = markSentryEgress();
    await chooseNewClient(page);

    await expectContainedInBookingBoundary(page);
    expect(injected()).toEqual({ broken: 1, status: 404, notFoundHeader: "1" });
    await expectReportedOnceFromBrowser(page, since, "UnrecognizedActionError");
    expect(
      serverEventsCarrying(readSentryEgress(since), "Failed to find Server Action"),
      "a stale tab raised a server-side Sentry event",
    ).toEqual([]);

    const control = markSentryEgress();
    const raw = await page.request.post(`/book/${seed.slug}`, { multipart: { probe: "a" } });
    expect(raw.status()).toBe(500);
    await waitForSentryEgress(
      (records) => serverEventsCarrying(records, MPA_ACTION_NOT_FOUND)[0],
      { since: control },
    );

    await expectTryAgainRecovers(page, seed.studioName);
  });
});
