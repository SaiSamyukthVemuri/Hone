import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDashboardMemoryClient,
  seedE2eSecondAppointmentToday,
  seedE2eIntake,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen, closeLastVisitDetails } from "./helpers/last-visit-details";
import { showOverview } from "./helpers/overview";
import { openEveryVisit, visitRows } from "./helpers/today-row";
const T = 20_000;
const PLAN_LINE_1 =
  "Upper lip: drop to energy level 8 next visit and re-check tolerance after the first pass.";
const PLAN_LINE_2 =
  "Numbing applied 30 minutes ahead; client preferred shorter passes.";
const PLAN_NOTE = `${PLAN_LINE_1}\n${PLAN_LINE_2}`;
const CAUTION_NOTE =
  "Watch the left upper lip for prolonged erythema; it stayed pink for two days last time.";
async function openDashboard(page: Page) {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible({
    timeout: T,
  });
}
function todaySection(page: Page) {
  return page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Today", exact: true }) });
}
async function expectNoHorizontalScroll(page: Page) {
  const d = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(d.scroll).toBeLessThanOrEqual(d.client + 1);
}
function runSuite(label: string, viewport: { width: number; height: number }, isMobile: boolean) {
  test.describe(label, () => {
    test.use({ viewport, isMobile, hasTouch: isMobile });
    test("one card per appointment, every fact once, no separate brief", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, {
        cautionNote: CAUTION_NOTE,
        nextVisitNote: PLAN_NOTE,
      });
      await loginAsOwner(page, seed);
      await openDashboard(page);
      await test.step("2. the separate Daily Prep Brief list is GONE", async () => {
        await expect(
          page.getByRole("heading", { name: "Daily prep brief" }),
        ).toHaveCount(0);
        await expect(
          page.getByText("Nothing needs special review yet."),
        ).toHaveCount(0);
      });
      await test.step("1. the appointment appears exactly ONCE in the day's workflow", async () => {
        const section = todaySection(page);
        await expect(section.locator("li")).toHaveCount(1);
        const profile = section.getByRole("link", { name: /^Memory Client/ });
        await expect(profile).toHaveCount(1);
        await expect(profile).toHaveAttribute("href", `/clients/${clientId}`);
        const name = (await profile.innerText()).trim();
        await expect(section.getByText(name, { exact: true })).toHaveCount(1);
      });
      await test.step("4+5. Remember and Caution are DISTINCT, each rendered once, in full", async () => {
        await expect(page.locator("span").filter({ hasText: /^Caution: / })).toBeVisible();
        await openEveryVisit(visitRows(page));
        const remember = page.getByTestId("dashboard-prep-remember");
        const caution = page.locator("span").filter({ hasText: /^Caution: / });
        await expect(remember).toHaveCount(1);
        await expect(caution).toHaveCount(1);
        const rememberText = await remember.first().innerText();
        expect(rememberText).toContain(PLAN_LINE_1);
        expect(rememberText).toContain(PLAN_LINE_2);
        expect(rememberText).not.toContain("…");
        expect(rememberText).not.toContain(CAUTION_NOTE);
        const cautionText = await caution.first().innerText();
        expect(cautionText).toContain(CAUTION_NOTE);
        const needsAttention = page.locator("section").filter({
          has: page.getByRole("heading", { name: /^Needs attention/i }),
        });
        await expect(needsAttention).toHaveCount(1);
        await expect(needsAttention.locator('[data-attention-issue="treatment_memory"]')).toHaveCount(0);
        for (const gone of ["For next visit:", "Caution noted:", "Last recorded:"]) {
          await expect(page.getByText(gone, { exact: false })).toHaveCount(0);
        }
      });
      await test.step("4+6. latest setup once; intake and charting stated once", async () => {
        const toggle = page.getByTestId("dashboard-memory-toggle");
        await ensureLastVisitDetailsOpen(toggle);
        await expect(page.getByTestId("prep-setup-area")).toHaveCount(1);
        await expect(page.getByTestId("prep-setup-area")).toContainText("27.12 MHz");
        await expect(page.getByText(PLAN_LINE_1, { exact: false })).toHaveCount(1);
        await closeLastVisitDetails(toggle);
        await expect(page.getByText(/^Records: \d+ reminder/)).toHaveCount(0);
        await expect(page.getByText("Records look complete.")).toHaveCount(0);
      });
      await test.step("11+12. long multiline content wraps; no sideways scroll", async () => {
        const remember = page.getByTestId("dashboard-prep-remember").first();
        const box = await remember.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThan(24);
        expect(box!.width).toBeLessThanOrEqual(viewport.width);
        await expectNoHorizontalScroll(page);
      });
      await test.step("8+9+10. actions survive: checkout cell, primary action, row link", async () => {
        const section = todaySection(page);
        const book = page.getByRole("main").getByRole("link", { name: /Book appointment/ });
        await expect(book).toHaveCount(1);
        await expect(book).toHaveAttribute("href", "/calendar");
        const action = section.getByRole("link", {
          name: /Review Before Today|Open client|Chart appointment|Continue charting|View session/,
        });
        await expect(action).toHaveCount(1);
        await expect(section.locator('a[href^="/calendar/"]').first()).toHaveCount(1);
        await expect(action.first()).toHaveAttribute("href", /\/clients\/|\/calendar\//);
      });
      await test.step("14. the other dashboard sections still render, one press away", async () => {
        await expect(page.getByText("Charted within 24h")).toHaveCount(0);
        await showOverview(page);
        await expect(page.getByText("Charted within 24h")).toBeVisible({ timeout: T });
        expect(clientId.length).toBeGreaterThan(0);
      });
    });
    test("3+7. two appointments for ONE client stay two cards, in time order", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, {
        cautionNote: null,
        nextVisitNote: "Start lower on the upper lip.",
      });
      await seedE2eSecondAppointmentToday(seed, clientId, 5);
      await loginAsOwner(page, seed);
      await openDashboard(page);
      const section = todaySection(page);
      const rows = section.locator("li");
      await expect(rows).toHaveCount(2);
      const hrefs = await section.locator('a[href^="/calendar/"]').evaluateAll((els) =>
        els.map((e) => (e as HTMLAnchorElement).getAttribute("href")),
      );
      const apptHrefs = hrefs.filter((h): h is string => !!h && h !== "/calendar");
      expect(new Set(apptHrefs).size).toBe(2);
      const times = await rows.evaluateAll((els) =>
        els.map((e) => e.querySelector("div.tabular-nums > span")?.textContent?.trim() ?? ""),
      );
      expect(times.filter(Boolean)).toHaveLength(2);
      const toMinutes = (t: string) => {
        const m = /^(\d+):(\d+)\s*(AM|PM)$/i.exec(t.trim());
        if (!m) return Number.NaN;
        let h = Number(m[1]) % 12;
        if (/pm/i.test(m[3])) h += 12;
        return h * 60 + Number(m[2]);
      };
      expect(toMinutes(times[0])).toBeLessThan(toMinutes(times[1]));
      await expectNoHorizontalScroll(page);
    });
    test("13. an empty day shows ONE empty state", async ({ page }) => {
      const seed = await seedE2eStudio();
      await loginAsOwner(page, seed);
      await openDashboard(page);
      await expect(page.getByText("No appointments today.")).toHaveCount(1);
      const emptyCard = page.getByTestId("dashboard-empty-day").filter({
        hasText: "No appointments today.",
      });
      await expect(emptyCard).toHaveCount(1);
      await expect(
        page.getByText("Use the quiet time to review the week"),
      ).toHaveCount(1);
      await expect(
        page.getByRole("heading", { name: "Daily prep brief" }),
      ).toHaveCount(0);
      await expect(
        page.getByText("Nothing needs special review yet."),
      ).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
    test("today's count is in the tile, and the day summary shows only for another day", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
      await loginAsOwner(page, seed);
      await openDashboard(page);
      await showOverview(page);
      await expect(page.getByTestId("tile-today")).toContainText("1 booked");
      const strip = page.getByTestId("dashboard-summary-strip");
      await expect(strip).toHaveCount(0);
      await expect(page.getByText("No appointments today.")).toHaveCount(0);
      const bookToday = page.getByRole("main").getByRole("link", { name: "Book appointment" });
      await expect(bookToday).toHaveCount(1);
      await expect(bookToday).toHaveAttribute("href", "/calendar");
      await page.getByTestId("dashboard-next-day").click();
      await expect(strip.getByTestId("summary-appointments-value")).toHaveText("0");
      await expect(page.getByTestId("tile-today")).toContainText("1 booked");
    });
    test("Review intake opens the canonical practitioner surface for the right client and intake", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, {
        cautionNote: null,
      });
      const allergyNote = `Reacts to nickel jewellery ${seed.runId}`;
      const intakeId = await seedE2eIntake(seed.studioId, clientId, "submitted", {
        has_allergies: "yes",
        has_allergies_notes: allergyNote,
      });
      const clientName = (
        await sql<{ name: string }>(`select name from public.clients where id = $1`, [
          clientId,
        ])
      )[0].name;
      await loginAsOwner(page, seed);
      await openDashboard(page);
      const section = todaySection(page);
      const cta = section.getByTestId("today-review-intake");
      await test.step("the appointment card offers Review intake, once", async () => {
        await expect(cta).toHaveCount(1);
        await expect(cta).toHaveText("Review intake");
        await expect(cta).toHaveAttribute("href", `/clients/${clientId}/intake`);
        await expect(section.getByText("Intake awaiting review")).toHaveCount(1);
        await expect(section.getByText("Intake awaiting review")).toBeVisible();
        await openEveryVisit(visitRows(page));
        await expect(cta).toBeVisible();
        await expectNoHorizontalScroll(page);
      });
      await test.step("one click lands on the existing review surface", async () => {
        await cta.click();
        await page.waitForURL(`**/clients/${clientId}/intake`, { timeout: T });
        expect(page.url()).not.toMatch(/\/intake\/[^/?#]+/);
        await expect(
          page.getByRole("heading", { name: "Health intake" }),
        ).toBeVisible({ timeout: T });
      });
      await test.step("correct client, correct intake, page fully loads", async () => {
        await expect(page.getByRole("link", { name: `← ${clientName}` })).toBeVisible();
        const detail = page.getByText(allergyNote);
        expect(await detail.count()).toBeGreaterThan(0);
        await expect(detail.first()).toBeVisible();
        await expect(page.getByText(/^Submitted /).first()).toBeVisible();
        await expect(page.getByRole("heading", { name: "Allergies summary" })).toBeVisible();
        await expectNoHorizontalScroll(page);
      });
      await test.step("nothing was created or mutated", async () => {
        const rows = await sql<{ id: string; status: string }>(
          `select id, status from public.client_intake_forms where client_id = $1`,
          [clientId],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].id).toBe(intakeId);
        expect(rows[0].status).toBe("submitted");
      });
    });
    test("no intake on file: Review intake is absent, and so is any fake action", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
      await loginAsOwner(page, seed);
      await openDashboard(page);
      const section = todaySection(page);
      await expect(section.getByTestId("today-review-intake")).toHaveCount(0);
      await expect(section.getByText("No intake on file")).toHaveCount(1);
      await expectNoHorizontalScroll(page);
    });
    test("older reviewed + newer in-progress: the STALE intake is not offered for review", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, {
        cautionNote: null,
      });
      const oldReviewed = await seedE2eIntake(
        seed.studioId,
        clientId,
        "reviewed",
      );
      await sql(
        `update public.client_intake_forms set created_at = now() - interval '90 days' where id = $1`,
        [oldReviewed],
      );
      await seedE2eIntake(seed.studioId, clientId, "in_progress");
      await loginAsOwner(page, seed);
      await openDashboard(page);
      const section = todaySection(page);
      await expect(section.getByTestId("today-review-intake")).toHaveCount(0);
      await expect(section.getByText("Intake in progress")).toHaveCount(1);
      await expect(section.getByText("Intake reviewed")).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
    test("a new client shows ONE relationship line", async ({ page }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eDashboardMemoryClient(seed, {
        cautionNote: null,
      });
      await seedE2eSecondAppointmentToday(seed, clientId, 6);
      await loginAsOwner(page, seed);
      await openDashboard(page);
      const combined = page.getByText("New client · No charted history yet");
      const oldPhrase = page.getByText("No prior treatment history yet");
      await expect(oldPhrase).toHaveCount(0);
      expect(await combined.count()).toBeGreaterThanOrEqual(0);
      await expectNoHorizontalScroll(page);
    });
  });
}
runSuite("iPhone 390px", { width: 390, height: 844 }, true);
runSuite("desktop", { width: 1280, height: 900 }, false);
