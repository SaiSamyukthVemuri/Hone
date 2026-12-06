import { test, expect } from "@playwright/test";
import {
  seedE2eDashboardMemoryClient,
  seedE2eStudio,
  seedPinnedNote,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 15_000;

const NOTE_OLDEST = "PINNEDONE prefers the 2pm slot";
const NOTE_MIDDLE = "PINNEDTWO park at the rear entrance";
const NOTE_NEWEST = "PINNEDTHREE bring the shorter cable";

test("every pinned note renders on the dashboard roster", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eDashboardMemoryClient(seed, {
    cautionNote: "Avoid the jawline",
    nextVisitNote: "Lower the energy one step",
  });

  await seedPinnedNote(seed.studioId, clientId, NOTE_OLDEST);
  await seedPinnedNote(seed.studioId, clientId, NOTE_MIDDLE);
  await seedPinnedNote(seed.studioId, clientId, NOTE_NEWEST);

  await loginAsOwner(page, seed);
  await page.goto("/dashboard");

  await test.step("ALL THREE pinned notes are visible", async () => {
    for (const text of [NOTE_NEWEST, NOTE_MIDDLE, NOTE_OLDEST]) {
      await expect(page.getByText(text, { exact: false }).first()).toBeVisible({ timeout: T });
    }
  });

  await test.step("they are distinct rows, newest first", async () => {
    const body = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    const iNew = body.indexOf("PINNEDTHREE");
    const iMid = body.indexOf("PINNEDTWO");
    const iOld = body.indexOf("PINNEDONE");
    expect(iNew).toBeGreaterThan(-1);
    expect(iMid).toBeGreaterThan(iNew);
    expect(iOld).toBeGreaterThan(iMid);
  });

  await test.step("the one-visit plan is readable alongside the pinned notes", async () => {
    await expect(page.getByTestId("dashboard-prep-remember")).toHaveText("From last visit, for today Lower the energy one step", { timeout: T });
    await expect(page.getByRole("button", { name: /^Last visit details for / })).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("all pinned notes still render, and the roster does not scroll sideways", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: null });

    await seedPinnedNote(seed.studioId, clientId, NOTE_OLDEST);
    await seedPinnedNote(seed.studioId, clientId, NOTE_MIDDLE);
    await seedPinnedNote(
      seed.studioId,
      clientId,
      `PINNEDLONG ${"averylongunbrokenwordthatcannotwrapnaturally".repeat(3)}`,
    );
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    for (const text of ["PINNEDLONG", NOTE_MIDDLE, NOTE_OLDEST]) {
      await expect(page.getByText(text, { exact: false }).first()).toBeVisible({ timeout: T });
    }

    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflows, "dashboard scrolls horizontally on a 390px viewport").toBe(false);
  });
});
