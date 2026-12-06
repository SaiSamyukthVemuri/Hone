import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql } from "./helpers/seed";

const T = 60_000;

function recordServerActions(page: Page) {
  const ids: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    const id = req.headers()["next-action"];
    if (id) ids.push(id);
  });
  return () => [...ids];
}

async function holdServerAction(page: Page) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = 0;
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"]) {
      held += 1;
      await gate;
    }
    await route.continue();
  });
  return { held: () => held, release: () => open() };
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function seedBlockedStudio(blockedDays: number) {
  const seed = await seedE2eStudio();
  const today = (
    await sql<{ d: string }>(
      `select to_char((now() at time zone (select timezone from public.studios where id = $1))::date, 'YYYY-MM-DD') as d`,
      [seed.studioId],
    )
  )[0]!.d;
  await sql(
    `insert into public.studio_blockouts (studio_id, starts_on, ends_on, reason)
     values ($1, $2, $3, 'book-next-fast e2e')`,
    [seed.studioId, today, addDays(today, blockedDays - 1)],
  );
  return { seed, today, expected: addDays(today, blockedDays) };
}

async function openBookingForm(page: Page, slug: string) {
  await page.goto(`/book/${slug}`);
  await page.getByRole("button", { name: /new client/i }).first().click();
  const service = page.locator("select").first();
  await expect(service).toBeVisible({ timeout: T });
}

test.describe("BOOK-NEXT-FAST-01: the public Next available press", () => {
  test.setTimeout(T * 3);

  test("acknowledges immediately, lands on the right day, loads its slots, and issues ONE request", async ({
    page,
  }) => {
    const { seed, today, expected } = await seedBlockedStudio(10);

    const serverActions = recordServerActions(page);

    await openBookingForm(page, seed.slug);

    const dateInput = page.locator('input[type="date"]').first();
    await expect(dateInput).toHaveValue(today, { timeout: T });

    const button = page.getByRole("button", { name: /^next available$/i });
    await expect(button).toBeVisible({ timeout: T });
    const idsBeforePress = new Set(serverActions());
    expect(
      idsBeforePress.size,
      "expected the day's slot fetch to have already run, so its id is known",
    ).toBeGreaterThan(0);

    const gate = await holdServerAction(page);

    await button.click();

    const pending = page.getByRole("button", { name: /finding/i });
    await expect(pending).toBeVisible({ timeout: 10_000 });
    await expect(pending).toBeDisabled();
    await expect(dateInput).toHaveValue(today);
    expect(gate.held(), "the gate never held the action").toBeGreaterThan(0);

    gate.release();

    await expect(dateInput).toHaveValue(expected, { timeout: 30_000 });
    await expect(pending).toHaveCount(0, { timeout: 30_000 });

    await expect(
      page.getByRole("button", { name: /\d{1,2}:\d{2}\s*(AM|PM)/i }).first(),
    ).toBeVisible({ timeout: 30_000 });

    await page.unrouteAll({ behavior: "ignoreErrors" });

    const newIds = serverActions().filter((id) => !idsBeforePress.has(id));
    expect(
      new Set(newIds).size,
      `expected exactly one new action (the lookup), saw ${new Set(newIds).size}`,
    ).toBe(1);
    expect(newIds, "the next-available lookup must be dispatched exactly once").toHaveLength(1);
  });

  test("at 390px the same press acknowledges and lands", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { seed, today, expected } = await seedBlockedStudio(10);
    await openBookingForm(page, seed.slug);

    const dateInput = page.locator('input[type="date"]').first();
    await expect(dateInput).toHaveValue(today, { timeout: T });

    const button = page.getByRole("button", { name: /^next available$/i });
    await expect(button).toBeVisible({ timeout: T });

    const box = await button.boundingBox();
    expect(box, "the control must have a box").not.toBeNull();

    const gate = await holdServerAction(page);
    await button.click();
    await expect(page.getByRole("button", { name: /finding/i })).toBeVisible({
      timeout: 10_000,
    });
    expect(gate.held()).toBeGreaterThan(0);
    gate.release();

    await expect(dateInput).toHaveValue(expected, { timeout: 30_000 });
    await page.unrouteAll({ behavior: "ignoreErrors" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "the booking form must not overflow 390px").toBeLessThanOrEqual(0);
  });

  test("a horizon with nothing open says so, and does not hang", async ({
    page,
  }) => {
    const { seed, today } = await seedBlockedStudio(400);
    await openBookingForm(page, seed.slug);

    const dateInput = page.locator('input[type="date"]').first();
    await expect(dateInput).toHaveValue(today, { timeout: T });

    const button = page.getByRole("button", { name: /^next available$/i });
    await expect(button).toBeVisible({ timeout: T });

    const started = Date.now();
    await button.click();
    await expect(
      page.getByText(/no availability|nothing available|fully booked/i).first(),
    ).toBeVisible({ timeout: 30_000 });
    const elapsed = Date.now() - started;

    expect(elapsed, `full-horizon miss took ${elapsed}ms`).toBeLessThan(10_000);
    await expect(dateInput).toHaveValue(today);
  });
});
