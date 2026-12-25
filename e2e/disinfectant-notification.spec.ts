import { test, expect, type Request } from "@playwright/test";
import { seedE2eStudio, seedE2eOverdueDisinfectant, sql } from "./helpers/seed";
import { localDateString } from "../lib/booking/tz";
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
  await expect(alerts.getByText("Replace disinfectant now")).toBeVisible();
  await expect(
    alerts.getByText("A disinfectant record is overdue for replacement."),
  ).toBeVisible();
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
  await expect(page.getByText("Replace disinfectant now")).toHaveCount(0);
  await expect(page.getByTestId("operational-alerts")).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});

test("HON-304: a disinfectant due today gets an amber notice in the bell, Notification Centre and dashboard, and clears when discarded", async ({
  page,
}, testInfo) => {
  const providerRequests: string[] = [];
  page.on("request", (req: Request) => {
    if (/api\.resend\.com|api\.twilio\.com|twilio\.com/.test(req.url())) {
      providerRequests.push(req.url());
    }
  });
  const studio = await seedE2eStudio();
  const [{ timezone }] = await sql<{ timezone: string }>("select timezone from public.studios where id = $1", [studio.studioId]);
  const today = localDateString(new Date(), timezone);
  const dueToday = await seedE2eOverdueDisinfectant(studio, { name: "Due today E2E jar", datePrepared: today, discardDueDate: today });
  const overdue = await seedE2eOverdueDisinfectant(studio, { name: "Overdue E2E jar" });
  await seedE2eOverdueDisinfectant(studio, { name: "Later E2E jar", datePrepared: today, discardDueDate: "2099-02-01" });
  await loginAsOwner(page, studio);

  const bell = page.getByRole("button", { name: /Notifications, \d+ unread/i }).first();
  await expect(bell).toBeVisible();
  const unread = async () => Number(/(\d+) unread/i.exec((await bell.getAttribute("aria-label")) ?? "")?.[1] ?? NaN);
  const unreadBefore = await unread();
  expect(unreadBefore).toBeGreaterThanOrEqual(2);

  await page.goto("/notifications");
  const notices = page.getByTestId("disinfectant-notice");
  await expect(notices).toHaveCount(2);
  const amber = notices.and(page.locator('[data-notice-state="due_today"]'));
  const urgent = notices.and(page.locator('[data-notice-state="overdue"]'));
  await expect(amber).toContainText("Disinfectant replacement due today.");
  await expect(amber).toContainText("Due today E2E jar");
  await expect(urgent).toContainText("Replace disinfectant now");
  await expect(urgent).toContainText(/\d+ days overdue/);
  await expect(page.getByText("Later E2E jar")).toHaveCount(0);
  for (const [w, h] of [[1440, 900], [810, 1080], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.screenshot({ path: testInfo.outputPath(`hon304-notifications-${w}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/dashboard");
  const item = page.locator(`li[data-todo-id="disinfectant_due:${dueToday.recordId}"]`).first();
  await expect(item).toContainText("Replacement due today", { timeout: 20_000 });
  await expect(page.locator(`li[data-todo-id="disinfectant_due:${overdue.recordId}"]`).first()).toContainText(/days overdue/);
  for (const [w, h] of [[1440, 900], [810, 1080], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await item.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`hon304-dashboard-${w}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/notifications");
  await amber.getByRole("link", { name: "Review disinfectant records" }).click();
  await expect(page).toHaveURL(new RegExp(`record=${dueToday.recordId}`));
  const row = page.locator("li", { hasText: "Due today E2E jar" });
  const editForm = row.locator("form", { has: page.getByRole("button", { name: "Save changes" }) });
  await editForm.getByLabel("Actual date discarded").fill(today);
  await editForm.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(async () => (await sql<{ d: string | null }>("select date_discarded::text as d from public.record_keeping_disinfectants where id = $1", [dueToday.recordId]))[0]?.d ?? null)
    .toBe(today);

  await page.goto("/notifications");
  await expect(page.getByTestId("disinfectant-notice")).toHaveCount(1);
  await expect(page.locator('[data-notice-state="due_today"]')).toHaveCount(0);
  await expect.poll(unread).toBe(unreadBefore - 1);
  await page.goto("/dashboard");
  await expect(page.locator(`li[data-todo-id="disinfectant_due:${overdue.recordId}"]`).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`li[data-todo-id="disinfectant_due:${dueToday.recordId}"]`)).toHaveCount(0);
  expect(providerRequests).toEqual([]);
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
