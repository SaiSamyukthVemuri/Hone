import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, seedE2eIntake, seedE2eDashboardClient, getOwnerPractitionerId, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { showAllAttention, showOverview } from "./helpers/overview";
const T = 20_000;
const DAY = 86_400_000;
async function seedStudioWithMoney() {
  const seed = await seedE2eStudio();
  const prac = await getOwnerPractitionerId(seed.studioId);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','e2e dashboard dismissal proof')`,
    [seed.studioId],
  );
  const visit = async (label: string, priceCents: number, daysAgo: number, cardCents?: number, cashCents?: number) => {
    const { clientId, name } = await seedE2eDashboardClient(seed, { label });
    const serviceId = randomUUID();
    await sql(
      `insert into public.services (id, studio_id, name, modality, default_duration_minutes, price_cents, active)
       values ($1,$2,$3,'electrolysis',60,$4,true)`,
      [serviceId, seed.studioId, `${label} service`, priceCents],
    );
    const apptId = randomUUID();
    const ends = new Date(Date.now() - daysAgo * DAY).toISOString();
    const starts = new Date(Date.now() - daysAgo * DAY - 3_600_000).toISOString();
    await sql(
      `insert into public.appointments (id, studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
       values ($1,$2,$3,$4,$5,$6,$7,60,0,$7,'completed')`,
      [apptId, seed.studioId, clientId, prac, serviceId, starts, ends],
    );
    const sessionId = randomUUID();
    await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, appointment_id, modality) values ($1,$2,$3,$4,$5,'electrolysis')`, [
      sessionId,
      seed.studioId,
      clientId,
      prac,
      apptId,
    ]);
    if (cardCents) {
      await sql(
        `insert into public.payment_charge_attempts (id, studio_id, client_id, session_id, charge_reason, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
         values ($1,$2,$3,$4,'session_payment',$5,$6,'cad','succeeded',false)`,
        [randomUUID(), seed.studioId, clientId, sessionId, prac, cardCents],
      );
    }
    if (cashCents) {
      await sql(
        `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
         values ($1,$2,'paid_cash',$3,'cad',$4,$5)`,
        [seed.studioId, apptId, cashCents, priceCents, prac],
      );
    }
    return { clientId, name, serviceId, apptId };
  };
  const unpaid = await visit("Unpaid", 12000, 2);
  const partial = await visit("Partial", 21000, 4, undefined, 6550);
  const intakeClient = await seedE2eDashboardClient(seed, { label: "Intake" });
  await seedE2eIntake(seed.studioId, intakeClient.clientId, "submitted");
  return { seed, unpaid, partial, intakeClient, visit, prac };
}
// The heading of Needs attention carries no number. The one count is on its tile in the overview.
async function counts(page: Page) {
  const t = (await page.getByTestId("tile-attention").innerText()).trim();
  const clients = (await page.getByTestId("tile-attention").locator("strong").innerText()).trim();
  const items = /\b(\d+) items?\b/.exec(t);
  if (!/^\d+$/.test(clients) || !items) throw new Error(`unexpected Needs attention tile: ${t}`);
  return { clients: Number(clients), items: Number(items[1]) };
}
const stillOwed = (page: Page, name: string) => page.getByTestId("practice-still-owed").getByRole("listitem").filter({ hasText: name });
const unpaidItemOf = (page: Page, name: string) => page.locator("li[data-attention-client]").filter({ hasText: name }).locator('[data-attention-issue="unpaid"]');
const AMOUNT = /[$€£]\s?\d|\d+\.\d\d|\bCAD\b|\bUSD\b/;
async function expectNoAmount(page: Page) {
  const main = page.locator("main");
  await expect(main).not.toContainText(AMOUNT);
  expect(await main.innerHTML(), "no amount in hover text, labels or other attributes").not.toMatch(/[$€£]\s?\d|\bCAD\b|\bUSD\b|Cents/);
}
// Until React moves a streamed part into place it sits in a hidden container, where innerText has no line breaks.
const tileOnPage = (page: Page) => expect(page.getByTestId("tile-attention")).toBeVisible({ timeout: T });
const panel = (page: Page) => page.locator("#needs-attention-list");
const dismissIn = (page: Page, clientName: string) => page.locator(`li[data-attention-client]`).filter({ hasText: clientName }).getByTestId("attention-dismiss").first();
async function openDashboard(page: Page, path = "/dashboard") {
  await page.goto(path);
  await showOverview(page);
  await tileOnPage(page);
  await expect(page.getByTestId("tile-attention").locator("strong")).toHaveText(/^\d+$/, { timeout: T });
  await showAllAttention(page);
}
async function reloadDashboard(page: Page) {
  await page.reload();
  await showAllAttention(page);
}
async function moneyHashes(seed: E2eSeed) {
  const out: Record<string, string> = {};
  for (const t of ["payment_charge_attempts", "appointment_settlements", "appointments", "studio_payment_jurisdictions", "services"]) {
    const r = await sql<{ h: string }>(`select coalesce(md5(string_agg(x::text, '|' order by x::text)), 'empty') as h from public.${t} x where studio_id = $1`, [seed.studioId]);
    out[t] = r[0]!.h;
  }
  return out;
}
const GATE_ON = process.env.HONE_DASHBOARD_DISMISSALS_ENABLED === "true";
const gated: typeof test = GATE_ON ? test : (test.skip as unknown as typeof test);
const UNPAID_ON = process.env.HONE_DASHBOARD_UNPAID_ENABLED === "true";
const unpaidGated: typeof test = UNPAID_ON ? test : (test.skip as unknown as typeof test);
const gatedWithUnpaid: typeof test = GATE_ON && UNPAID_ON ? test : (test.skip as unknown as typeof test);
test.describe("Dashboard Needs attention: dismissal", () => {
  gatedWithUnpaid("names the unpaid visit without an amount, dismisses per owner across reload and a second device, reappears on a real change, never touches money", async ({ page, browser }) => {
    const { seed, unpaid, partial, intakeClient } = await seedStudioWithMoney();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(unpaidItemOf(page, unpaid.name)).toContainText("Visit not fully paid", { timeout: T });
    await expect(unpaidItemOf(page, partial.name)).toContainText("Visit not fully paid");
    await expectNoAmount(page);
    const start = await counts(page);
    expect(start.clients).toBe(3);
    expect(start.items).toBeGreaterThanOrEqual(3);
    await expect(page.locator("li[data-attention-client]")).toHaveCount(start.clients);
    await expect(page.locator("#needs-attention-heading")).toHaveText("Needs attention");
    await expect(page.getByTestId("dashboard-tiles")).not.toContainText(/clients to review/i);
    const before = await moneyHashes(seed);
    await page.locator("li[data-attention-client]").filter({ hasText: unpaid.name }).locator('[data-attention-issue="unpaid"]').getByTestId("attention-dismiss").click();
    await expect.poll(() => counts(page), { timeout: T }).toEqual({ clients: start.clients, items: start.items - 1 });
    await dismissIn(page, intakeClient.name).click();
    const afterTwo = { clients: start.clients - 1, items: start.items - 2 };
    await expect.poll(() => counts(page), { timeout: T }).toEqual(afterTwo);
    await reloadDashboard(page);
    await tileOnPage(page);
    await expect.poll(() => counts(page), { timeout: T }).toEqual(afterTwo);
    await expect(unpaidItemOf(page, unpaid.name)).toHaveCount(0);
    await expect(unpaidItemOf(page, partial.name)).toHaveCount(1);
    await expect(page.getByTestId("attention-dismissed-toggle")).toContainText("Dismissed (2)");
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await page2.setViewportSize({ width: 1280, height: 900 });
    await loginByMagicLink(page2, seed.ownerEmail);
    await openDashboard(page2);
    await expect.poll(() => counts(page2), { timeout: T }).toEqual(afterTwo);
    await expect(unpaidItemOf(page2, unpaid.name)).toHaveCount(0);
    await expect(unpaidItemOf(page2, partial.name)).toHaveCount(1);
    await expect(page2.getByTestId("attention-dismissed-toggle")).toContainText("Dismissed (2)");
    expect(await moneyHashes(seed)).toEqual(before);
    await seedE2eIntake(seed.studioId, intakeClient.clientId, "submitted");
    await reloadDashboard(page);
    await expect(page.locator("li[data-attention-client]").filter({ hasText: intakeClient.name })).toBeVisible({ timeout: T });
    await sql(`update public.services set price_cents = 15000 where id = $1`, [unpaid.serviceId]);
    await reloadDashboard(page);
    await expect(unpaidItemOf(page, unpaid.name)).toHaveCount(1, { timeout: T });
    await page.locator("li[data-attention-client]").filter({ hasText: partial.name }).locator('[data-attention-issue="unpaid"]').getByTestId("attention-dismiss").click();
    await expect(unpaidItemOf(page, partial.name)).toHaveCount(0, { timeout: T });
    await page.getByTestId("attention-dismissed-toggle").click();
    await page.getByTestId("attention-restore").first().click();
    await expect(unpaidItemOf(page, partial.name)).toHaveCount(1, { timeout: T });
    await expectNoAmount(page);
    expect(await moneyHashes(seed)).toEqual({ ...before, services: (await moneyHashes(seed)).services });
    await ctx2.close();
  });
  gated("setup status stays visible in Settings after its reminder is dismissed", async ({ page }) => {
    const { seed } = await seedStudioWithMoney();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const setupDismiss = page.locator("[data-attention-studio] [data-testid='attention-dismiss'], li:not([data-attention-client]) [data-testid='attention-dismiss']").first();
    const hasSetup = (await setupDismiss.count()) > 0;
    console.log(`SETUP REMINDER PRESENT: ${hasSetup}`);
    test.skip(!hasSetup, "fresh e2e studio shows no setup reminder here");
    await setupDismiss.click();
    await page.goto("/settings/payments");
    await expect(page.locator("main")).toContainText(/not connected|connect|set up|not set up/i);
  });
  gated("AP2-5: a resolved studio reminder's dismissal is restored by the after() restore of a real request; client/unpaid dismissals are left alone", async ({ page }) => {
    const { seed } = await seedStudioWithMoney();
    const owner = (await sql<{ user_id: string }>(`select user_id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`, [seed.studioId]))[0]!.user_id;
    const keys = { studioA: "legacy_setup:studio", studioB: "no_services:studio", untouched: "unpaid:ap25-untouched" };
    for (const k of Object.values(keys)) {
      await sql(`insert into public.dashboard_attention_events (studio_id, user_id, item_key, instance_token, action) values ($1, $2, $3, 'ap25', 'dismiss')`, [seed.studioId, owner, k]);
    }
    const latest = async (key: string) => (await sql<{ action: string; n: string }>(
      `select (array_agg(action order by seq desc))[1] as action, count(*)::text as n from public.dashboard_attention_events where studio_id = $1 and user_id = $2 and item_key = $3`,
      [seed.studioId, owner, key],
    ))[0]!;
    expect((await latest(keys.studioA)).action).toBe("dismiss");
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect.poll(async () => (await latest(keys.studioA)).action, { timeout: T }).toBe("restore");
    await expect.poll(async () => (await latest(keys.studioB)).action, { timeout: T }).toBe("restore");
    expect((await latest(keys.studioA)).n).toBe("2");
    expect((await latest(keys.studioB)).n).toBe("2");
    expect(await latest(keys.untouched)).toEqual({ action: "dismiss", n: "1" });
    await openDashboard(page);
    await page.waitForTimeout(3000);
    expect((await latest(keys.studioA)).n).toBe("2");
    expect((await latest(keys.studioB)).n).toBe("2");
  });
  (GATE_ON || !UNPAID_ON ? test.skip : test)("gate OFF: no Dismiss, no Dismissed view, no note; the one count and the unpaid visits still work", async ({ page }) => {
    const { seed, unpaid, partial } = await seedStudioWithMoney();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    const c = await counts(page);
    expect(c.clients).toBe(3);
    await expect(unpaidItemOf(page, unpaid.name)).toContainText("Visit not fully paid");
    await expect(unpaidItemOf(page, partial.name)).toContainText("Visit not fully paid");
    await expectNoAmount(page);
    await expect(page.getByTestId("attention-dismiss")).toHaveCount(0);
    await expect(page.getByTestId("attention-dismissed")).toHaveCount(0);
    await expect(page.getByTestId("attention-dismissed-toggle")).toHaveCount(0);
    await expect(page.getByTestId("attention-dismissals-unavailable")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/could not read your dismissed/i);
    await expect(page.getByTestId("needs-attention-unpaid-toggle")).toBeVisible();
    await expect(page.getByTestId("dashboard-tiles")).not.toContainText(/clients to review/i);
  });
  (UNPAID_ON ? test.skip : test)("unpaid gate OFF: no unpaid section, even at ?unpaid=all; the one count and other reminders still work", async ({ page }) => {
    const { seed, unpaid, partial, intakeClient } = await seedStudioWithMoney();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    for (const path of ["/dashboard", "/dashboard?unpaid=all"]) {
      await openDashboard(page, path);
      expect((await counts(page)).clients).toBeGreaterThan(0);
      await expect(panel(page)).toBeVisible({ timeout: T });
      await expect(page.locator("li[data-attention-client]").filter({ hasText: intakeClient.name })).toBeVisible({ timeout: T });
      await expect(page.locator('[data-attention-issue="unpaid"]')).toHaveCount(0);
      await expect(page.getByTestId("needs-attention-unpaid-window")).toHaveCount(0);
      await expect(page.getByTestId("needs-attention-unpaid-toggle")).toHaveCount(0);
      await expect(unpaidItemOf(page, unpaid.name)).toHaveCount(0);
      await expect(unpaidItemOf(page, partial.name)).toHaveCount(0);
      const main = page.locator("main");
      await expect(main).not.toContainText(/not fully paid|Payment could not be checked|Show all outstanding|unpaid balances/i);
      await expectNoAmount(page);
      await expect(page.getByTestId("dashboard-tiles")).not.toContainText(/clients to review/i);
      if (!GATE_ON) {
        await expect(page.getByTestId("attention-dismiss")).toHaveCount(0);
        await expect(page.getByTestId("attention-dismissed")).toHaveCount(0);
        await expect(page.getByTestId("attention-dismissed-toggle")).toHaveCount(0);
        await expect(page.getByTestId("attention-dismissals-unavailable")).toHaveCount(0);
        await expect(main).not.toContainText(/could not read your dismissed/i);
      }
    }
  });
  test("a non-owner sees no amounts and no Dismiss", async ({ page }) => {
    const { seed } = await seedStudioWithMoney();
    const member = await seedE2eMember(seed);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginByMagicLink(page, member.email);
    await page.goto("/dashboard");
    await expect(page.locator("main")).toBeVisible({ timeout: T });
    await showOverview(page);
    await showAllAttention(page);
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("attention-dismiss")).toHaveCount(0);
    await expect(page.getByTestId("attention-dismissed")).toHaveCount(0);
    await expect(page.getByTestId("attention-dismissed-toggle")).toHaveCount(0);
    await expect(page.locator('[data-attention-issue="unpaid"]')).toHaveCount(0);
    await expect(page.getByTestId("needs-attention-unpaid-window")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/not fully paid/);
    await expectNoAmount(page);
  });
  for (const width of [320, 390, 1280]) {
    const touch = width < 1024;
    test.describe(`layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch });
    test("nothing runs sideways, controls are reachable", async ({ page }) => {
      const { seed } = await seedStudioWithMoney();
      await loginAsOwner(page, seed);
      await openDashboard(page);
      await expect(panel(page)).toBeVisible({ timeout: T });
      if (GATE_ON) {
        await expect(async () => {
          if (await page.getByTestId("attention-dismissed-toggle").count()) return;
          await dismissIn(page, "Intake").click({ timeout: 3_000 });
          await expect(page.getByTestId("attention-dismissed-toggle")).toBeVisible({ timeout: 5_000 });
        }).toPass({ timeout: 60_000 });
        await page.getByTestId("attention-dismissed-toggle").click();
        await expect(page.getByTestId("attention-restore").first()).toBeVisible({ timeout: T });
      }
      const report = await page.evaluate((vw) => {
        const doc = document.documentElement;
        const offenders: string[] = [];
        const scope = document.querySelector("#needs-attention-list")?.closest("section") ?? document.body;
        scope.querySelectorAll<HTMLElement>("a, li, button, p, span").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          if (r.right > vw + 1) offenders.push(`${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? el.textContent?.slice(0, 30)}] right ${Math.round(r.right)} > ${vw}`);
        });
        const dismiss = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="attention-dismiss"]')).map((b) => {
          const r = b.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        });
        return { scrollWidth: doc.scrollWidth, offenders, dismiss };
      }, width);
      console.log(`LAYOUT ${width}: ${JSON.stringify(report)}`);
      expect(report.scrollWidth, `scrollWidth ${report.scrollWidth}`).toBeLessThanOrEqual(width);
      expect(report.offenders, report.offenders.join("\n")).toEqual([]);
      if (GATE_ON) expect(report.dismiss.length).toBeGreaterThan(0);
      for (const d of report.dismiss) expect(d.h, `Dismiss height ${d.h}`).toBeGreaterThanOrEqual(touch ? 44 : 32);
      await page.screenshot({ path: test.info().outputPath(`needs-attention-${width}.png`), fullPage: false });
    });
    });
  }
  unpaidGated("a collected settlement reduces or clears the balance, and a still_owes note never creates an amount", async ({ page }) => {
    const { seed, unpaid, partial, visit, prac } = await seedStudioWithMoney();
    const noted = await visit("Noted", 30000, 6);
    const cardOnly = await visit("CardOnly", 21000, 7, 6550);
    const settle = (apptId: string, method: string, cents: number, quoted: number) =>
      sql(
        `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
         values ($1,$2,$3,$4,'cad',$5,$6)`,
        [seed.studioId, apptId, method, cents, quoted, prac],
      );
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(unpaidItemOf(page, partial.name)).toHaveCount(1, { timeout: T });
    await expect(unpaidItemOf(page, noted.name)).toHaveCount(1, { timeout: T });
    await expect(unpaidItemOf(page, cardOnly.name)).toHaveCount(0, { timeout: T });
    const cashed = await visit("Cashed", 21000, 5);
    await settle(cashed.apptId, "paid_cash", 5000, 21000);
    await settle(unpaid.apptId, "paid_e_transfer", 12000, 12000);
    await settle(noted.apptId, "still_owes", 77700, 30000);
    await reloadDashboard(page);
    await expect(unpaidItemOf(page, cashed.name)).toHaveCount(1, { timeout: T });
    await expect(unpaidItemOf(page, unpaid.name)).toHaveCount(0);
    await expectNoAmount(page);
    await page.goto("/financials?period=month");
    await expect(stillOwed(page, cashed.name)).toContainText("160.00", { timeout: T });
    await expect(stillOwed(page, partial.name)).toContainText("144.50");
    await expect(stillOwed(page, noted.name)).toContainText("300.00");
    await expect(stillOwed(page, noted.name)).not.toContainText("777");
    await expect(stillOwed(page, unpaid.name)).toHaveCount(0);
  });
  unpaidGated("HON-65: a visit the appointment page calls Paid is never listed, even with a price recorded on its session", async ({ page }) => {
    const { seed, unpaid, visit } = await seedStudioWithMoney();
    const paid = await visit("PaidWithPrice", 21000, 3, 21000);
    await sql(`update public.sessions set price_paid_cents = 21000 where appointment_id = $1`, [paid.apptId]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(unpaidItemOf(page, unpaid.name)).toHaveCount(1, { timeout: T });
    await expect(unpaidItemOf(page, paid.name)).toHaveCount(0);
    await expect(page.locator("li[data-attention-client]").filter({ hasText: paid.name }).getByText(/Unpaid|Amount unavailable|outstanding/i)).toHaveCount(0);
    await expect(page.getByTestId("needs-attention-unpaid-unlisted")).toHaveCount(0);
    await expect(page.locator("#needs-attention-list, [data-testid=needs-attention-unpaid-window]").first()).toBeVisible({ timeout: T });
    await page.goto(`/calendar/${paid.apptId}`);
    await expect(page.getByRole("heading", { name: "Payment" }).locator("xpath=..").getByText("Paid")).toBeVisible({ timeout: T });
  });
  unpaidGated("HON-65: a visit with no price on record is not listed but COUNTED, in words and with no amount", async ({ page }) => {
    const { seed, unpaid, visit } = await seedStudioWithMoney();
    const unknown = await visit("NoPrice", 0, 3);
    await sql(`update public.services set price_cents = null where id = $1`, [unknown.serviceId]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(unpaidItemOf(page, unknown.name)).toHaveCount(0, { timeout: T });
    const line = page.getByTestId("needs-attention-unpaid-unlisted");
    await expect(line).toBeVisible({ timeout: T });
    await expect(line).toContainText(/no price or payment detail Hone can verify, so (it is|they are) not listed/);
    await expect(line).not.toContainText(/\d\.\d\d/);
    expect(unpaid.name).toBeTruthy();
  });
  unpaidGated("All outstanding: an older unpaid visit is outside the 90-day default and shown by the toggle", async ({ page }) => {
    const { seed, partial, visit } = await seedStudioWithMoney();
    const older = await visit("Older", 8800, 100);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOwner(page, seed);
    await openDashboard(page);
    await expect(unpaidItemOf(page, partial.name)).toBeVisible({ timeout: T });
    await expect(unpaidItemOf(page, older.name)).toHaveCount(0);
    const note = page.getByTestId("needs-attention-unpaid-window");
    await expect(note).toContainText(/90/);
    await page.getByTestId("needs-attention-unpaid-toggle").click();
    await expect(page).toHaveURL(/unpaid=all/);
    await expect(unpaidItemOf(page, older.name)).toHaveCount(1, { timeout: T });
    await expect(unpaidItemOf(page, partial.name)).toHaveCount(1);
    await expectNoAmount(page);
    await page.getByTestId("needs-attention-unpaid-toggle").click();
    await expect(page).not.toHaveURL(/unpaid=all/);
    await expect(unpaidItemOf(page, older.name)).toHaveCount(0, { timeout: T });
  });
});
