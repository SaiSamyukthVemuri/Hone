import { test, expect, type Page, type Request } from "@playwright/test";
import { seedE2eStudio, seedE2eOverdueDisinfectant, sql } from "./helpers/seed";
import { addDays, localDateString } from "../lib/booking/tz";
import { loginAsOwner } from "./helpers/flows";
test("overdue disinfectant surfaces in Notification Centre and resolves on replacement", async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on("request", (req: Request) => {
    if (/api\.resend\.com|api\.twilio\.com|twilio\.com/.test(req.url())) {
      providerRequests.push(req.url());
    }
  });
  const studio = await seedE2eStudio();
  await seedE2eOverdueDisinfectant(studio, { name: "Barbicide E2E jar" });
  await seedE2eOverdueDisinfectant(studio, {
    name: "Newer in-use jar",
    datePrepared: "2099-01-01",
    discardDueDate: "2099-02-01",
  });
  const otherStudio = await seedE2eStudio();
  await seedE2eOverdueDisinfectant(otherStudio, { name: "OtherStudio Cavicide" });
  await loginAsOwner(page, studio);
  await expect(
    page.getByRole("button", { name: /Notifications, \d+ unread/i }).first(),
  ).toBeVisible();
  await page.goto("/notifications");
  const alerts = page.getByTestId("operational-alerts");
  await expect(alerts).toBeVisible();
  await expect(alerts.getByText(/^Overdue\s*Disinfectant replacement overdue by \d+ days\.$/)).toBeVisible();
  await expect(alerts.getByText(/Barbicide E2E jar/)).toBeVisible();
  await expect(alerts.getByText(/overdue/i).first()).toBeVisible();
  await expect(page.getByText("OtherStudio Cavicide")).toHaveCount(0);
  await alerts.getByRole("link", { name: "Review disinfectant records" }).click();
  await expect(page).toHaveURL(/\/records\?section=disinfectants&record=/);
  await expect(page.getByText("Barbicide E2E jar").first()).toBeVisible();
  await expect(page.getByText(/Overdue: replace now/i)).toBeVisible();
  const overdueRow = page.locator("li", { hasText: "Barbicide E2E jar" });
  const editForm = overdueRow.locator("form", {
    has: page.getByRole("button", { name: "Save changes" }),
  });
  await expect(editForm.getByLabel("Actual date discarded")).toBeVisible();
  await editForm.getByLabel("Actual date discarded").fill("2020-02-01");
  await editForm.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Overdue: replace now/i)).toHaveCount(0);
  await page.goto("/notifications");
  await expect(page.getByText(/Disinfectant replacement/)).toHaveCount(0);
  await expect(page.getByTestId("operational-alerts")).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});

const SIZES = [["desktop", 1440, 900], ["ipad", 810, 1080], ["phone", 390, 844]] as const;
// Constraint: these two zones are exactly 24 hours apart, so moving the studio from one to the other is the next midnight.
const DAY_ZERO_ZONE = "Pacific/Pago_Pago";
const NEXT_DAY_ZONE = "Pacific/Tongatapu";

function watchProviders(page: Page): string[] {
  const requests: string[] = [];
  page.on("request", (req: Request) => {
    if (/api\.resend\.com|api\.twilio\.com|twilio\.com/.test(req.url())) requests.push(req.url());
  });
  return requests;
}
const todoItem = (page: Page, recordId: string) => page.locator(`li[data-todo-id="disinfectant_due:${recordId}"]`).first();
const noticeFor = (page: Page, name: string) => page.getByTestId("disinfectant-notice").filter({ hasText: name });
const bellOf = (page: Page) => page.getByTestId("nav-notifications").filter({ visible: true });
const unreadIn = async (page: Page) => Number(/(\d+) unread/i.exec((await bellOf(page).getAttribute("aria-label")) ?? "")?.[1] ?? 0);
async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("HON-304: the day before, the due day and overdue each show in the bell, Notification Centre and dashboard at every size, and clear when discarded", async ({
  page,
}, testInfo) => {
  const providerRequests = watchProviders(page);
  const studio = await seedE2eStudio();
  const [{ timezone }] = await sql<{ timezone: string }>("select timezone from public.studios where id = $1", [studio.studioId]);
  const today = localDateString(new Date(), timezone);
  const seeded = async (name: string, due: string) => ({ name, ...(await seedE2eOverdueDisinfectant(studio, { name, datePrepared: addDays(due, -14), discardDueDate: due })) });
  const overdue = { ...(await seeded("Late E2E jar", addDays(today, -1))), text: "Disinfectant replacement overdue by 1 day." };
  const dueToday = { ...(await seeded("Today E2E jar", today)), text: "Disinfectant replacement due today." };
  const dueTomorrow = { ...(await seeded("Tomorrow E2E jar", addDays(today, 1))), text: "Disinfectant replacement due tomorrow." };
  const later = await seeded("Later E2E jar", addDays(today, 2));
  const stages = [overdue, dueToday, dueTomorrow];
  await loginAsOwner(page, studio);
  await expect(bellOf(page)).toBeVisible();
  const unreadBefore = await unreadIn(page);
  expect(unreadBefore).toBeGreaterThanOrEqual(3);

  for (const [size, width, height] of SIZES) {
    await test.step(size, async () => {
      await page.setViewportSize({ width, height });

      await page.goto("/notifications");
      await expect(page.getByTestId("disinfectant-notice")).toHaveCount(3);
      expect(await page.getByTestId("disinfectant-notice").evaluateAll((els) => els.map((e) => e.getAttribute("data-notice-state")))).toEqual(["overdue", "due_today", "due_tomorrow"]);
      for (const s of stages) await expect(noticeFor(page, s.name)).toContainText(s.text);
      await expect(page.getByText(later.name)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: testInfo.outputPath(`hon304-notifications-${size}.png`), fullPage: true });

      await bellOf(page).click();
      const alerts = page.getByTestId("notifications-panel").getByRole("region", { name: "Safety alerts" });
      await expect(alerts.getByRole("link")).toHaveText(stages.map((s) => `${s.name}: ${s.text}`));
      await expect(alerts.getByRole("link").last()).toHaveAttribute("href", new RegExp(`record=${dueTomorrow.recordId}`));
      await page.screenshot({ path: testInfo.outputPath(`hon304-bell-${size}.png`) });

      await page.goto("/dashboard");
      for (const s of stages) {
        await expect(todoItem(page, s.recordId)).toContainText(s.text, { timeout: 20_000 });
        await expect(page.locator(`li[data-todo-id="disinfectant_due:${s.recordId}"]`)).toHaveCount(1);
      }
      await expect(page.locator(`li[data-todo-id="disinfectant_due:${later.recordId}"]`)).toHaveCount(0);
      await todoItem(page, dueTomorrow.recordId).scrollIntoViewIfNeeded();
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: testInfo.outputPath(`hon304-dashboard-${size}.png`) });
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await todoItem(page, dueTomorrow.recordId).getByRole("link", { name: "Open record" }).click();
  await expect(page).toHaveURL(new RegExp(`record=${dueTomorrow.recordId}`));
  const row = page.locator("li", { hasText: dueTomorrow.name });
  await expect(row.getByText("Due tomorrow", { exact: true })).toBeVisible();
  const editForm = row.locator("form", { has: page.getByRole("button", { name: "Save changes" }) });
  await editForm.getByLabel("Actual date discarded").fill(today);
  await editForm.getByRole("button", { name: "Save changes" }).click();
  const stored = () =>
    sql<{ name: string; due: string; discarded: string | null }>(
      "select disinfectant_name as name, discard_due_date::text as due, date_discarded::text as discarded from public.record_keeping_disinfectants where id = $1",
      [dueTomorrow.recordId],
    ).then((rows) => rows[0]);
  await expect.poll(stored).toEqual({ name: dueTomorrow.name, due: addDays(today, 1), discarded: today });

  await page.goto("/notifications");
  await expect(page.getByTestId("disinfectant-notice")).toHaveCount(2);
  await expect(noticeFor(page, dueTomorrow.name)).toHaveCount(0);
  await expect.poll(() => unreadIn(page)).toBe(unreadBefore - 1);
  await page.goto("/dashboard");
  await expect(todoItem(page, overdue.recordId)).toBeVisible({ timeout: 20_000 });
  await expect(todoItem(page, dueToday.recordId)).toBeVisible();
  await expect(page.locator(`li[data-todo-id="disinfectant_due:${dueTomorrow.recordId}"]`)).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});

// Dismiss is behind a server switch, as in dashboard-attention-dismissal.spec.ts: the run that proves it turns the switch on.
const dismissTest: typeof test = process.env.HONE_DASHBOARD_DISMISSALS_ENABLED === "true" ? test : (test.skip as unknown as typeof test);
dismissTest("HON-304: a dismissed warning stays away for its own stage and returns at the studio's next midnight", async ({ page }) => {
  const studio = await seedE2eStudio();
  const moveTo = (zone: string) => sql("update public.studios set timezone = $2 where id = $1", [studio.studioId, zone]);
  await moveTo(DAY_ZERO_ZONE);
  const now = new Date();
  const today = localDateString(now, DAY_ZERO_ZONE);
  expect(localDateString(now, NEXT_DAY_ZONE)).toBe(addDays(today, 1));
  const warned = await seedE2eOverdueDisinfectant(studio, { name: "Warned E2E jar", datePrepared: addDays(today, -14), discardDueDate: addDays(today, 1) });
  const due = await seedE2eOverdueDisinfectant(studio, { name: "Due E2E jar", datePrepared: addDays(today, -14), discardDueDate: today });
  const untouched = await seedE2eOverdueDisinfectant(studio, { name: "Untouched E2E jar", datePrepared: addDays(today, -14), discardDueDate: addDays(today, 1) });
  await loginAsOwner(page, studio);

  await page.goto("/dashboard");
  await expect(todoItem(page, warned.recordId)).toContainText("Disinfectant replacement due tomorrow.", { timeout: 20_000 });
  await expect(todoItem(page, due.recordId)).toContainText("Disinfectant replacement due today.");
  for (const r of [warned, due]) {
    await todoItem(page, r.recordId).getByTestId("attention-dismiss").click();
    await expect(todoItem(page, r.recordId)).toHaveCount(0, { timeout: 20_000 });
  }
  await page.reload();
  await expect(todoItem(page, untouched.recordId)).toBeVisible({ timeout: 20_000 });
  await expect(todoItem(page, warned.recordId)).toHaveCount(0);
  await expect(todoItem(page, due.recordId)).toHaveCount(0);

  await moveTo(NEXT_DAY_ZONE);
  await page.reload();
  await expect(todoItem(page, warned.recordId)).toContainText("Disinfectant replacement due today.", { timeout: 20_000 });
  await expect(todoItem(page, due.recordId)).toContainText("Disinfectant replacement overdue by 1 day.");
  await expect(todoItem(page, untouched.recordId)).toContainText("Disinfectant replacement due today.");
});

test("HON-304: a new batch of the same disinfectant offers to discard the earlier one, records who and when, and only then clears its notice", async ({
  page,
}, testInfo) => {
  const studio = await seedE2eStudio();
  const [{ timezone }] = await sql<{ timezone: string }>("select timezone from public.studios where id = $1", [studio.studioId]);
  const today = localDateString(new Date(), timezone);
  const earlier = await seedE2eOverdueDisinfectant(studio, { name: "Replace E2E spray" });
  const twin = await seedE2eOverdueDisinfectant(studio, { name: "Replace E2E spray" });
  const other = await seedE2eOverdueDisinfectant(studio, { name: "Other E2E wipe" });
  const [{ id: ownerId }] = await sql<{ id: string }>(
    "select id from public.practitioners where studio_id = $1 and email = $2",
    [studio.studioId, studio.ownerEmail],
  );
  const discardedOn = async (id: string) =>
    (await sql<{ d: string | null }>("select date_discarded::text as d from public.record_keeping_disinfectants where id = $1", [id]))[0]?.d ?? null;
  await loginAsOwner(page, studio);

  await page.goto("/notifications");
  await expect(page.getByTestId("disinfectant-notice").filter({ hasText: "Replace E2E spray" })).toHaveCount(2);

  const fillNewBatch = async () => {
    await page.goto("/records?section=disinfectants&view=add");
    await page.getByLabel("Date prepared").fill(today);
    await page.getByLabel("Disinfectant name").fill("replace e2e SPRAY");
  };
  const offer = page.getByTestId("discard-previous-offer");
  const earlierBox = offer.locator(`input[name="discard_previous_id"][value="${earlier.recordId}"]`);

  await fillNewBatch();
  await expect(offer).toBeVisible();
  await expect(offer.locator('input[name="discard_previous_id"]')).toHaveCount(2);
  await expect(earlierBox).not.toBeChecked();
  await expect(offer).toContainText("2019-12-01");
  const twinBox = offer.locator(`input[name="discard_previous_id"][value="${twin.recordId}"]`);
  await expect(twinBox).not.toBeChecked();
  const labelOf = async (id: string) => (await offer.locator("label", { has: page.locator(`input[value="${id}"]`) }).innerText()).trim();
  const [earlierLabel, twinLabel] = [await labelOf(earlier.recordId), await labelOf(twin.recordId)];
  expect(earlierLabel).toContain("2019-12-01");
  expect(twinLabel).toContain("2019-12-01");
  expect(earlierLabel).toMatch(/Logged .+ · Ref [0-9A-F]{6}/);
  expect(earlierLabel).not.toBe(twinLabel);
  await expect(offer.locator(`input[value="${other.recordId}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "Add disinfectant record" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Record saved." })).toBeVisible();
  expect(await discardedOn(earlier.recordId)).toBeNull();
  await page.goto("/notifications");
  await expect(page.getByTestId("disinfectant-notice").filter({ hasText: "Replace E2E spray" })).toHaveCount(2);

  await fillNewBatch();
  await expect(earlierBox).toBeVisible();
  await expect(earlierBox).not.toBeChecked();
  for (const [w, h] of [[1440, 900], [810, 1080], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await offer.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`hon304-discard-offer-${w}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await earlierBox.check();
  await page.getByRole("button", { name: "Add disinfectant record" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Record saved." })).toBeVisible();
  await expect.poll(() => discardedOn(earlier.recordId)).toBe(today);
  expect(await discardedOn(other.recordId)).toBeNull();
  expect(await discardedOn(twin.recordId)).toBeNull();

  const [kept] = await sql<{ name: string; prepared: string; due: string }>(
    "select disinfectant_name as name, date_prepared::text as prepared, discard_due_date::text as due from public.record_keeping_disinfectants where id = $1",
    [earlier.recordId],
  );
  expect(kept).toEqual({ name: "Replace E2E spray", prepared: "2019-12-01", due: "2020-01-01" });
  const events = await sql<{ action: string; changed: string[]; actor: string | null; actor_name: string | null; recent: boolean }>(
    `select action, changed_fields as changed, actor_practitioner_id::text as actor, actor_display_name as actor_name,
            created_at > now() - interval '10 minutes' as recent
       from public.record_keeping_audit_events where record_id = $1 order by created_at`,
    [earlier.recordId],
  );
  const discard = events.filter((e) => e.action === "updated");
  expect(discard).toHaveLength(1);
  expect(discard[0].changed).toEqual(["date_discarded"]);
  expect(discard[0].actor).toBe(ownerId);
  expect(discard[0].actor_name).toBeTruthy();
  expect(discard[0].recent).toBe(true);

  await page.goto("/notifications");
  await expect(page.getByTestId("disinfectant-notice").filter({ hasText: "Replace E2E spray" })).toHaveCount(1);
  await expect(page.getByTestId("disinfectant-notice").filter({ hasText: "Other E2E wipe" })).toHaveCount(1);
});
