import { test, expect } from "@playwright/test";
import {
  seedE2eDashboardMemoryClient,
  seedE2eStudio,
  seedPinnedNote,
  getPinnedNoteById,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// ===========================================================================
// CHLOE-DASH-01 — both production complaints, on the real dashboard
// ===========================================================================
//
//   "Not all the pinned notes show up on dashboard. If I pin multiple notes I
//    need to see all of them."
//
// The second half of that report — changing the row action — was reverted for a
// concurrency reason recorded in the PR, so this spec covers the notes only.
//
// THREE notes on purpose: the old roster rendered exactly one, so a two-note
// fixture would have passed against the defect roughly half the time depending
// on ordering. Three makes "only the newest" unmistakable.
// ===========================================================================

const T = 15_000;

const NOTE_OLDEST = "PINNEDONE prefers the 2pm slot";
const NOTE_MIDDLE = "PINNEDTWO park at the rear entrance";
const NOTE_NEWEST = "PINNEDTHREE bring the shorter cable";

test("every pinned note renders on the dashboard roster", async ({ page }) => {
  const seed = await seedE2eStudio();
  // This fixture ALREADY seeds a confirmed appointment today (now + 2h) and
  // returns its id. Seeding a second one for the same client collides with the
  // studio-wide no-overlap exclusion constraint, which is exactly how the first
  // run of this spec failed in CI.
  const { clientId } = await seedE2eDashboardMemoryClient(seed, {
    cautionNote: "Avoid the jawline",
    nextVisitNote: "Lower the energy one step",
  });

  // Seeded oldest-first so the roster has to sort, not merely echo insertion.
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
    // Same fixture, same reason: it already owns today's appointment.

    await seedPinnedNote(seed.studioId, clientId, NOTE_OLDEST);
    await seedPinnedNote(seed.studioId, clientId, NOTE_MIDDLE);
    // A long unbroken note is the overflow case: it must wrap, not widen the page.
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

// ===========================================================================
// Chloe (via Sam, 6 Dec 2026): the dashboard pinned note shows Edit only. Delete lives
// inside the editor as a red "Delete note" and asks first. Cancelling either the
// confirmation or the editor leaves the note exactly as it was. Owner only, as before.
// ===========================================================================
for (const width of [1280, 390]) {
  test.describe(`delete inside the editor at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("the row shows Edit only; the editor's Delete note confirms first", async ({ page }, testInfo) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
      const text = "PINNEDDEL bring the shorter cable";
      const noteId = await seedPinnedNote(seed.studioId, clientId, text);
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const edit = page.getByRole("button", { name: /^Edit pinned note for .*PINNEDDEL/ });
      await expect(edit).toBeVisible({ timeout: T });
      await expect(page.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
      const pinned = page.locator("section[aria-label='Pinned notes']").first();
      await pinned.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`dashboard-${width}-1-row.png`) });

      await edit.click();
      const del = page.getByRole("button", { name: /^Delete note for .*PINNEDDEL/ });
      await expect(del).toBeVisible();
      await expect(del).toHaveText("Delete note");
      await page.screenshot({ path: testInfo.outputPath(`dashboard-${width}-2-editor.png`) });

      await del.click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Delete pinned note?");
      await page.screenshot({ path: testInfo.outputPath(`dashboard-${width}-3-confirm.png`) });

      await test.step("cancelling the confirmation keeps the note and the open editor", async () => {
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole("textbox", { name: /^Edit pinned note for / })).toHaveValue(text);
        expect((await getPinnedNoteById(noteId))?.text).toBe(text);
      });

      await test.step("cancelling the editor leaves the note unchanged", async () => {
        await page.getByRole("textbox", { name: /^Edit pinned note for / }).fill("changed but cancelled");
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(edit).toBeVisible();
        expect((await getPinnedNoteById(noteId))?.text).toBe(text);
      });

      await test.step("confirming deletes the note", async () => {
        await edit.click();
        await del.click();
        await dialog.getByRole("button", { name: "Delete note", exact: true }).click();
        await expect(dialog).toBeHidden({ timeout: T });
        await expect.poll(async () => getPinnedNoteById(noteId), { timeout: T }).toBeNull();
        await expect(page.getByText(text)).toHaveCount(0);
      });
    });
  });
}
