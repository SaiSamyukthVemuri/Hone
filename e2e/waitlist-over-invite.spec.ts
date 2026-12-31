import { test, expect } from "@playwright/test";
import { seedE2eStudio, seedE2eMember, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { onKappaBuild } from "./helpers/kappa-build";
const DECLARE_NOTHING = (() => {}) as unknown as typeof test;
const T = 30_000;
const CRON_SECRET = "dummy-cron-secret";
const RECIPIENTS = 6;
async function ownerUserId(seed: E2eSeed) {
  const r = await sql<{ user_id: string }>(`select user_id from public.practitioners where studio_id = $1 and role = 'owner' and user_id is not null limit 1`, [seed.studioId]);
  return r[0]!.user_id;
}
async function seedWaiting(seed: E2eSeed, count: number, prefixes: string[] = []) {
  const owner = await ownerUserId(seed);
  await sql(`select * from public.open_new_client_waitlist_admission_round($1,$2,50)`, [seed.studioId, owner]);
  const people: { name: string; email: string }[] = [];
  for (let i = 0; i < count; i++) {
    const name = `Beyond Person ${i} ${seed.runId}`;
    const email = `${prefixes[i] ?? "hold+"}beyond-${i}-${seed.runId}@harness.local`;
    await sql(`select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`, [seed.studioId, owner, name, email]);
    people.push({ name, email });
  }
  return people;
}
test.describe("invite beyond the estimate", () => {
  test("an owner reaches it from the Waitlist page, confirms once, and every chosen client is sent exactly once", async ({ page }) => {
    test.setTimeout(180_000);
    const seed = await seedE2eStudio();
    const people = await seedWaiting(seed, RECIPIENTS);
    const mark = markResendLedger();
    await loginAsOwner(page, seed);
    await page.locator('[data-testid="nav-waitlist"]').first().click();
    await expect(page).toHaveURL((url) => url.pathname === "/waitlist", { timeout: T });
    const link = page.locator('[data-testid="over-invite-link"] a');
    await expect(link).toBeVisible({ timeout: T });
    await expect(link).toHaveText("Invite beyond the estimate");
    await expect(page.locator('[data-testid="over-invite-link"]')).toContainText("You confirm once; sending continues in the background.");
    await link.click();
    await expect(page).toHaveURL((url) => url.pathname === "/waitlist/over-invite", { timeout: T });
    await page.getByLabel("Service").selectOption({ label: seed.serviceName });
    await page.getByRole("button", { name: "Show numbers" }).click();
    const form = page.locator('[data-testid="over-invite-confirm"]');
    await expect(form).toBeVisible({ timeout: T });
    for (const p of people) await form.getByLabel(p.name).check();
    await expect(page.locator('[data-testid="over-invite-line"]')).toBeVisible();
    await form.getByRole("checkbox", { name: /I understand some clients may find no availability/ }).check();
    await form.getByRole("button", { name: "Send invitations" }).click();
    await expect(page.locator('[data-testid="over-invite-result"]')).toContainText(`${RECIPIENTS} confirmed`, { timeout: 60_000 });
    const waiting = await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 and state in ('pending','claimed')`, [seed.studioId]);
    expect(waiting[0]!.n, "some of the batch is left for the background route").toBeGreaterThan(0);
    const refused = await page.request.get("/api/cron/waitlist-invitation-batches", { headers: { Authorization: "Bearer not-the-secret" } });
    expect(refused.status()).toBe(onKappaBuild ? 404 : 401);
    expect((await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 and state in ('pending','claimed')`, [seed.studioId]))[0]!.n).toBe(waiting[0]!.n);
    const waitingNow = async () => (await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 and state in ('pending','claimed')`, [seed.studioId]))[0]!.n;
    if (onKappaBuild) {
      // Constraint: Kappa answers 404 to every cron call (middleware.ts), so the rest of the batch waits and nobody gets a second email.
      const closed = await page.request.get("/api/cron/waitlist-invitation-batches", { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
      expect(closed.status()).toBe(404);
      expect(await waitingNow()).toBe(waiting[0]!.n);
      const sentNow = RECIPIENTS - waiting[0]!.n;
      await page.goto("/settings/waitlist/over-invite");
      await expect(page.locator('[data-testid="batch-progress"]').first()).toContainText(`${sentNow} sent · ${waiting[0]!.n} waiting to send`, { timeout: T });
      const mailed = readResendLedger(mark, { runId: seed.runId }).map((r) => r.to.toLowerCase());
      expect(mailed).toHaveLength(sentNow);
      expect(new Set(mailed).size).toBe(sentNow);
      return;
    }
    for (let call = 0; call < 4 && (await waitingNow()) > 0; call++) {
      const ran = await page.request.get("/api/cron/waitlist-invitation-batches", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, timeout: 90_000 });
      expect(ran.status()).toBe(200);
      const summary = await ran.json();
      expect(summary.ok).toBe(true);
      expect(JSON.stringify(summary)).not.toMatch(/@|harness\.local/);
    }
    expect(await waitingNow()).toBe(0);
    await page.goto("/settings/waitlist/over-invite");
    await expect(page.locator('[data-testid="batch-progress"]').first()).toContainText(`${RECIPIENTS} sent · 0 waiting to send`, { timeout: T });
    const states = await sql<{ state: string; n: number }>(`select state, count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 group by 1`, [seed.studioId]);
    expect(states).toEqual([{ state: "sent", n: RECIPIENTS }]);
    const sent = readResendLedger(mark, { runId: seed.runId }).map((r) => r.to.toLowerCase());
    for (const p of people) expect(sent.filter((to) => to === p.email.toLowerCase()), p.email).toHaveLength(1);
  });
  test("the owner retries a refused delivery through the page: only that person is attempted again, nobody else", async ({ page }) => {
    test.setTimeout(240_000);
    const seed = await seedE2eStudio();
    const people = await seedWaiting(seed, 3, ["success+", "success+", "reject+"]);
    const [okA, okB, refused] = people;
    const mark = markResendLedger();
    await loginAsOwner(page, seed);
    await page.locator('[data-testid="nav-waitlist"]').first().click();
    await page.locator('[data-testid="over-invite-link"] a').click();
    await expect(page).toHaveURL((url) => url.pathname === "/waitlist/over-invite", { timeout: T });
    await page.getByLabel("Service").selectOption({ label: seed.serviceName });
    await page.getByRole("button", { name: "Show numbers" }).click();
    const form = page.locator('[data-testid="over-invite-confirm"]');
    for (const p of people) await form.getByLabel(p.name).check();
    await form.getByRole("checkbox", { name: /I understand some clients may find no availability/ }).check();
    await form.getByRole("button", { name: "Send invitations" }).click();
    await expect(page.locator('[data-testid="over-invite-result"]')).toContainText("3 confirmed", { timeout: 60_000 });
    const waitingNow = async () => (await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 and state in ('pending','claimed')`, [seed.studioId]))[0]!.n;
    for (let call = 0; call < 4 && (await waitingNow()) > 0; call++) {
      expect((await page.request.get("/api/cron/waitlist-invitation-batches", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, timeout: 90_000 })).status()).toBe(200);
    }
    await page.goto("/settings/waitlist/over-invite");
    const progress = page.locator('[data-testid="batch-progress"]').first();
    await expect(progress).toContainText("2 sent", { timeout: T });
    await expect(progress).toContainText("1 refused by the email provider");
    const attempts = () => readResendLedger(mark, { runId: seed.runId }).map((r) => r.to.toLowerCase());
    const count = (to: string) => attempts().filter((x) => x === to.toLowerCase()).length;
    expect([okA, okB, refused].map((p) => count(p.email))).toEqual([1, 1, 1]);
    await page.getByRole("checkbox", { name: /of the 1 refused deliveries now/ }).check();
    await page.getByRole("button", { name: "Retry refused deliveries" }).click();
    await expect(page.getByText("0 resent, 1 still not delivered.")).toBeVisible({ timeout: 60_000 });
    expect([okA, okB, refused].map((p) => count(p.email))).toEqual([1, 1, 2]);
    await page.goto("/settings/waitlist/over-invite");
    await expect(page.locator('[data-testid="batch-progress"]').first()).toContainText("2 sent", { timeout: T });
    const states = await sql<{ state: string; n: number }>(`select state, count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 group by 1 order by 1`, [seed.studioId]);
    expect(states).toEqual([{ state: "failed", n: 1 }, { state: "sent", n: 2 }]);
  });
  test("a non-owner sees no link on the Waitlist page and the page refuses them", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedWaiting(seed, 1);
    const member = await seedE2eMember(seed);
    await loginByMagicLink(page, member.email);
    await page.goto("/settings/waitlist");
    await expect(page.getByText("Only studio owners can see the new-client waitlist.")).toBeVisible({ timeout: T });
    await expect(page.locator('[data-testid="over-invite-link"]')).toHaveCount(0);
    await expect(page.getByText("Invite beyond the estimate")).toHaveCount(0);
    await page.goto("/settings/waitlist/over-invite");
    await expect(page.getByText("Only studio owners can invite beyond the estimate.")).toBeVisible({ timeout: T });
    await expect(page.locator('[data-testid="over-invite-confirm"]')).toHaveCount(0);
  });
});
for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(`invite beyond the estimate, every weekday closed (${label})`, () => {
    test.use({ viewport });
    const narrowOnly: typeof test = label === "phone" ? test : DECLARE_NOTHING;
    narrowOnly("reads zero, shows the scope, refuses without the acknowledgement, and sends each person once with it", async ({ page }) => {
      test.setTimeout(240_000);
      const seed = await seedE2eStudio();
      const people = await seedWaiting(seed, 2);
      await sql(`update public.studio_availability_default set is_open = false where studio_id = $1`, [seed.studioId]);
      const mark = markResendLedger();
      await loginAsOwner(page, seed);
      await page.goto("/waitlist");
      await expect(page.getByTestId("allowance-unavailable")).toHaveCount(0);
      await expect(page.getByText("We couldn’t check availability just now.")).toHaveCount(0);
      await page.locator('[data-testid="over-invite-link"] a').click();
      await expect(page).toHaveURL((url) => url.pathname === "/waitlist/over-invite", { timeout: T });
      await page.getByLabel("Service").selectOption({ label: seed.serviceName });
      await page.getByRole("button", { name: "Show numbers" }).click();
      const form = page.locator('[data-testid="over-invite-confirm"]');
      await expect(form).toBeVisible({ timeout: T });
      await expect(page.locator('[data-testid="over-invite-line"]')).toContainText("0 estimated appointments available");
      await expect(page.getByText("We couldn't load the numbers just now.")).toHaveCount(0);
      const scope = page.locator('[data-testid="over-invite-scope"]');
      await expect(scope).toContainText(`Service: ${seed.serviceName}`);
      await expect(scope).toContainText("Booking window: next 7 days, any day");
      await expect(scope).toContainText("People selected: 0");
      await form.getByLabel(people[0].name).check();
      await expect(scope).toContainText("People selected: 1");
      await form.getByLabel(people[1].name).check();
      await expect(scope).toContainText("People selected: 2");
      const ack = form.getByRole("checkbox", { name: "These clients may open the invitation and find no times to book." });
      await expect(ack).toBeVisible();
      await form.getByRole("checkbox", { name: /I understand some clients may find no availability/ }).check();
      await form.getByRole("button", { name: "Send invitations" }).click();
      await expect(page.locator('[data-testid="over-invite-notice"]')).toContainText("Tick the box to confirm: These clients may open the invitation and find no times to book. Nothing was sent.", { timeout: T });
      expect(readResendLedger(mark, { runId: seed.runId })).toHaveLength(0);
      expect((await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1`, [seed.studioId]))[0]!.n).toBe(0);
      await expect(ack).not.toBeChecked();
      await form.getByRole("checkbox", { name: /I understand some clients may find no availability/ }).check();
      await ack.check();
      await form.getByRole("button", { name: "Send invitations" }).click();
      await expect(page.locator('[data-testid="over-invite-result"]')).toContainText("2 confirmed", { timeout: 90_000 });
      for (let call = 0; call < 4; call++) {
        const waiting = (await sql<{ n: number }>(`select count(*)::int n from public.waitlist_invitation_batch_items where studio_id=$1 and state in ('pending','claimed')`, [seed.studioId]))[0]!.n;
        if (waiting === 0) break;
        expect((await page.request.get("/api/cron/waitlist-invitation-batches", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, timeout: 90_000 })).status()).toBe(200);
      }
      const sent = readResendLedger(mark, { runId: seed.runId }).map((r) => r.to.toLowerCase());
      for (const p of people) expect(sent.filter((to) => to === p.email.toLowerCase()), p.email).toHaveLength(1);
    });
  });
}
