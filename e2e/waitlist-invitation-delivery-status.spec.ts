import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 30_000;

async function openAdmissionRound(seed: E2eSeed) {
  const owner = await sql<{ user_id: string }>(
    `select user_id from public.practitioners
      where studio_id = $1 and role = 'owner' and user_id is not null limit 1`,
    [seed.studioId],
  );
  await sql(
    `select * from public.open_new_client_waitlist_admission_round($1,$2,20)`,
    [seed.studioId, owner[0]!.user_id],
  );
}

async function seedWaitingEntry(seed: E2eSeed, name: string, email: string) {
  const rows = await sql<{ id: string }>(
    `insert into public.new_client_waitlist_entries
       (id, studio_id, name, email, status, source)
     values (gen_random_uuid(), $1, $2, $3, 'waiting', 'public_booking')
     returning id`,
    [seed.studioId, name, email],
  );
  return rows[0]!.id;
}

async function invite(page: Page, name: string) {
  const entry = page.locator("li[data-entry-id]").filter({ has: page.getByText(name, { exact: true }) });
  const invite = entry.getByTestId("row-invite").locator("> summary");
  if (!await invite.isVisible()) {
    await entry.getByTestId("waitlist-entry-details").locator("> summary").click();
  }
  await invite.click();
  const row = entry.getByTestId("invite-composer");
  await expect(row).toBeVisible({ timeout: T });
  const service = row.locator('[data-testid="composer-service"]');
  await service.selectOption({ index: 1 });
  await row.locator('[data-testid="composer-send"]').click();
}

test.describe("queue navigation cannot strand an in-flight invitation", () => {
  test("every navigation control is inert while a send is pending, and live after", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await openAdmissionRound(seed);
    const name = `Held Person ${seed.runId.slice(0, 6)}`;
    await seedWaitingEntry(seed, name, `hold+${seed.runId}@harness.local`);

    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist?section=waiting");
    await expect(page.getByText(name, { exact: false }).first()).toBeVisible({ timeout: T });

    const navs = page.locator('[data-waitlist-nav]');
    const before = await navs.count();
    expect(before, "no queue navigation rendered to guard").toBeGreaterThan(0);

    await invite(page, name);

    const submittedAt = Date.now();
    await expect(navs.first()).toHaveAttribute("data-pending", "true", { timeout: T });
    await page.waitForTimeout(1_500);
    await expect(
      navs.first(),
      "pending ended too early — the transport did not actually hold",
    ).toHaveAttribute("data-pending", "true");
    const pendingCount = await navs.count();
    for (let i = 0; i < pendingCount; i += 1) {
      const nav = navs.nth(i);
      await expect(nav).toHaveAttribute("aria-disabled", "true");
      expect(await nav.getAttribute("href"), "a usable href survived").toBeNull();
      expect(await nav.evaluate((el) => el.tagName)).not.toBe("A");
    }
    const urlDuring = page.url();
    await navs.first().click({ force: true }).catch(() => undefined);
    expect(page.url(), "navigation happened while pending").toBe(urlDuring);

    const notice = page.locator('[data-testid="invite-outcome"]');
    await expect(notice).toBeVisible({ timeout: T });
    await expect(notice).toContainText(name);
    await expect(notice).toContainText(/Invitation created/i);
    await expect(navs.first()).toHaveAttribute("data-pending", "false", { timeout: T });
    expect(
      Date.now() - submittedAt,
      "settled before the hold could have elapsed",
    ).toBeGreaterThanOrEqual(3_000);
    expect(await navs.first().getAttribute("href")).not.toBeNull();
  });
});

test.describe("delivery status survives revalidation", () => {
  test("a committed invitation reports its delivery AFTER the queue refreshes", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await openAdmissionRound(seed);
    const name = `Queue Person ${seed.runId.slice(0, 6)}`;
    await seedWaitingEntry(seed, name, `wl-${seed.runId}@harness.local`);

    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist");
    await expect(page.getByText(name, { exact: false }).first()).toBeVisible({ timeout: T });

    await invite(page, name);

    await expect(
      page.locator('[data-testid="invite-outcome"]'),
      "the notice did not survive revalidation",
    ).toBeVisible({ timeout: T });

    await expect(
      page.locator('[data-testid="invite-composer"]', { hasText: name }),
    ).toHaveCount(0);

    const notice = page.locator('[data-testid="invite-outcome"]');
    await expect(notice).toContainText(name);
    await expect(notice).toContainText(/Invitation created/i);
    await expect(notice).toHaveAttribute("data-invitation-exists", "true");
    await expect(notice).not.toContainText(/\b(delivered|opened|read)\b/i);
  });

  test("two prospects cannot wear each other's answer", async ({ page }) => {
    const seed = await seedE2eStudio();
    await openAdmissionRound(seed);
    const first = `Alpha ${seed.runId.slice(0, 6)}`;
    const second = `Beta ${seed.runId.slice(0, 6)}`;
    await seedWaitingEntry(seed, first, `a-${seed.runId}@harness.local`);
    await seedWaitingEntry(seed, second, `b-${seed.runId}@harness.local`);

    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist");

    await invite(page, first);
    const notice = page.locator('[data-testid="invite-outcome"]');
    await expect(notice).toContainText(first, { timeout: T });

    await invite(page, second);
    await expect(notice).toContainText(second, { timeout: T });
    await expect(notice).not.toContainText(first);
  });
});

test.describe("a redeemed invitation that never became a booking has an exit", () => {
  test("the operator closes it, and the row stops promising a return", async ({ page }) => {
    const seed = await seedE2eStudio();
    await openAdmissionRound(seed);
    const name = `Ghosted ${seed.runId.slice(0, 6)}`;
    const entryId = await seedWaitingEntry(seed, name, `gh-${seed.runId}@harness.local`);

    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist");
    await expect(page.getByText(name, { exact: false }).first()).toBeVisible({ timeout: T });

    await invite(page, name);
    await expect(
      page.locator('[data-testid="invite-outcome"]'),
      "the invitation did not commit",
    ).toBeVisible({ timeout: T });

    const stamped = await sql<{ id: string }>(
      `update public.new_client_waitlist_invitations
          set redeemed_at = now()
        where entry_id = $1 and studio_id = $2
          and redeemed_at is null and expired_at is null
          and released_at is null and declined_at is null
        returning id`,
      [entryId, seed.studioId],
    );
    expect(stamped.length, "no live invitation to redeem — the fixture is wrong").toBe(1);

    await page.goto(`${WAITLIST_PATH}?section=invited`);
    const row = page.locator(`li[data-entry-id="${entryId}"]`);
    await expect(row, "the entry left the queue").toBeVisible({ timeout: T });
    await expect(row).toHaveAttribute("data-entry-status", "invited");

    await row.getByTestId("waitlist-entry-details").locator("> summary").click();

    await expect(row.locator('[data-testid="waitlist-action-release"]')).toHaveCount(0);
    await expect(row.locator('[data-testid="waitlist-action-expire"]')).toHaveCount(0);

    const close = row.locator('[data-testid="waitlist-action-close"]');
    await expect(close, "the redeemed row still has no exit").toBeVisible({ timeout: T });
    await expect(close).toHaveText(/Close without booking/i);
    await expect(row.locator('[data-testid="row-status-meaning"]')).toContainText(
      /no booking has been recorded/i,
    );

    await close.click();
    await expect(row).toHaveCount(0, { timeout: T });
    await page.goto(`${WAITLIST_PATH}?section=released`);

    const moved = page.locator(`li[data-entry-id="${entryId}"]`);
    await expect(moved).toHaveAttribute("data-entry-status", "released", { timeout: T });

    await expect(moved.locator('[data-testid="waitlist-action-requeue"]')).toHaveCount(0);
    await expect(moved.locator('[data-testid="row-status-meaning"]')).toContainText(
      /used their invitation without booking/i,
    );
    await expect(moved.locator('[data-testid="row-status-meaning"]')).not.toContainText(
      /back in line/i,
    );

    await moved.getByTestId("waitlist-entry-details").locator("> summary").click();
    await expect(moved.getByText("Remove", { exact: true })).toBeVisible();

    const inv = await sql<{
      redeemed_at: string | null;
      closed_at: string | null;
      closed_by_practitioner_id: string | null;
      released_at: string | null;
    }>(
      `select redeemed_at, closed_at, closed_by_practitioner_id, released_at
         from public.new_client_waitlist_invitations where entry_id = $1`,
      [entryId],
    );
    expect(inv.length).toBe(1);
    expect(inv[0]!.redeemed_at, "the redemption was overwritten").not.toBeNull();
    expect(inv[0]!.closed_at, "the cycle was not recorded as closed").not.toBeNull();
    expect(inv[0]!.closed_by_practitioner_id, "the close has no actor").not.toBeNull();
    expect(inv[0]!.released_at, "a second terminal outcome was stamped").toBeNull();
  });
});
