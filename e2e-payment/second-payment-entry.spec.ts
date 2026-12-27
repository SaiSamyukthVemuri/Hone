import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "../e2e/helpers/flows";
import { getE2eServiceId, seedE2eDashboardClient, seedE2eMember, seedE2eStudio, seedE2eTodayAppointment, sql } from "../e2e/helpers/seed";

// Two people, or two tabs, record a payment for the same visit. The first record stays as it is, and the second person reads what is recorded.
// Made-up studios only, fake Stripe lane, no message leaves.
const REFUSED = "Nothing was done yet. Check the amount and press again.";
const PRICE_CHANGED = "The booked price has changed.";

async function visit(status: "confirmed" | "completed") {
  const studio = await seedE2eStudio();
  const { clientId } = await seedE2eDashboardClient(studio, { label: "Second entry client" });
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.services set price_cents = 9000 where id = $1 and studio_id = $2", [serviceId, studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1, 'CA', 'cad', 'operator', 'synthetic second payment entry')`,
    [studio.studioId],
  );
  const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId, startsMinutesFromNow: -45, endsMinutesFromNow: -15, withService: true, status });
  return { studio, serviceId, appointmentId };
}

async function secondOwner(studio: Awaited<ReturnType<typeof visit>>["studio"]) {
  const member = await seedE2eMember(studio);
  await sql("update public.practitioners set role = 'owner' where id = $1 and studio_id = $2", [member.practitionerId, studio.studioId]);
  return member.email;
}

const records = (appointmentId: string) =>
  sql<{ record: Record<string, unknown> }>("select to_jsonb(s) as record from public.appointment_settlements s where appointment_id = $1 order by recorded_at", [appointmentId]);
const statusOf = async (appointmentId: string) => (await sql<{ status: string }>("select status from public.appointments where id = $1", [appointmentId]))[0].status;

async function openCompleted(page: Page, appointmentId: string) {
  await page.goto(`/calendar/${appointmentId}`);
  const dialog = page.getByRole("alertdialog");
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByTestId("calendar-checkout").getByRole("button", { name: "Checkout", exact: true }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(dialog.getByTestId("settlement-open-paid_cash")).toBeEnabled();
  return dialog;
}

async function openFromDashboard(page: Page, appointmentId: string) {
  await page.goto("/dashboard");
  await page.locator(`#appointment-${appointmentId}`).getByRole("button", { name: "Checkout", exact: true }).click();
  return page.getByRole("alertdialog");
}

for (const [device, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false }],
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(`a second payment entry, ${device}`, () => {
    test.use(use);

    test("another person with another method and amount reads what is recorded, and nothing is added", async ({ page, browser, baseURL }) => {
      const { studio, appointmentId } = await visit("completed");
      const otherEmail = await secondOwner(studio);
      const otherContext = await browser.newContext({ ...use, baseURL: baseURL ?? undefined });
      try {
        const other = await otherContext.newPage();
        await loginAsOwner(page, studio);
        await loginByMagicLink(other, otherEmail);
        const mine = await openCompleted(page, appointmentId);
        const theirs = await openCompleted(other, appointmentId);

        await mine.getByTestId("settlement-open-paid_cash").click();
        await mine.getByRole("button", { name: "Record $90.00 CAD", exact: true }).click();
        await expect(mine).toBeHidden();
        const before = await records(appointmentId);
        expect(before).toHaveLength(1);
        expect(before[0].record).toMatchObject({ method: "paid_cash", amount_cents: 9000, superseded_at: null });

        await theirs.getByTestId("settlement-open-paid_e_transfer").click();
        await theirs.getByLabel("Amount received", { exact: true }).fill("40.00");
        await theirs.getByRole("button", { name: "Record $40.00 CAD", exact: true }).click();
        const answer = theirs.getByRole("alert");
        await expect(answer).toHaveText("Someone else already recorded a payment for this visit: Cash, $90.00 CAD. Your entry was not saved.");
        await expect(answer).toBeInViewport();
        await expect(theirs.getByTestId("confirm-dialog-confirm")).toHaveCount(0);
        await expect(other.getByText("Payment recorded.")).toHaveCount(0);
        expect(await records(appointmentId)).toEqual(before);

        await theirs.getByRole("button", { name: "Close", exact: true }).click();
        await expect(theirs).toBeHidden();
        await expect(other.getByTestId("calendar-checkout").getByTestId("appointment-settled_cash")).toBeVisible();
      } finally {
        await otherContext.close();
      }
    });

    test("the same entry sent again by the same person stays a quiet success", async ({ page, context }) => {
      const { studio, appointmentId } = await visit("completed");
      await loginAsOwner(page, studio);
      const second = await context.newPage();
      const first = await openCompleted(page, appointmentId);
      const again = await openCompleted(second, appointmentId);
      await first.getByTestId("settlement-open-paid_cash").click();
      await first.getByRole("button", { name: "Record $90.00 CAD", exact: true }).click();
      await expect(first).toBeHidden();
      const before = await records(appointmentId);
      expect(before).toHaveLength(1);

      await again.getByTestId("settlement-open-paid_cash").click();
      await again.getByRole("button", { name: "Record $90.00 CAD", exact: true }).click();
      await expect(again).toBeHidden();
      await expect(second.getByTestId("calendar-checkout").getByTestId("appointment-settled_cash")).toBeVisible();
      await expect(second.getByTestId("calendar-checkout").getByRole("alert")).toHaveCount(0);
      expect(await records(appointmentId)).toEqual(before);
    });

    test("after a refusal, a later entry shows its success and the old answer is gone", async ({ page }) => {
      const { studio, serviceId, appointmentId } = await visit("confirmed");
      await loginAsOwner(page, studio);
      const dialog = await openFromDashboard(page, appointmentId);
      await dialog.getByTestId("settlement-open-paid_cash").click();
      const record = dialog.getByRole("button", { name: "Record $90.00 CAD", exact: true });
      await expect(record).toBeEnabled();
      await sql("update public.services set price_cents = 10000 where id = $1 and studio_id = $2", [serviceId, studio.studioId]);
      await record.click();

      const sheet = page.getByTestId("quick-checkout-modal");
      await expect(sheet.getByText(PRICE_CHANGED)).toBeVisible();
      expect(await records(appointmentId)).toEqual([]);
      await sheet.getByTestId("settlement-open-paid_cash").click();
      await sheet.getByRole("button", { name: "Confirm payment · $100.00 CAD", exact: true }).click();
      await expect(sheet.getByTestId("appointment-settlement-recorded")).toContainText("Paid · cash");
      await expect(page.getByText(PRICE_CHANGED)).toHaveCount(0);
      const saved = await records(appointmentId);
      expect(saved).toHaveLength(1);
      expect(saved[0].record).toMatchObject({ method: "paid_cash", amount_cents: 10000 });
    });

    test("a press that comes too early shows the line and records nothing", async ({ page }) => {
      const { studio, appointmentId } = await visit("confirmed");
      await loginAsOwner(page, studio);
      await page.goto("/dashboard");
      const checkout = page.locator(`#appointment-${appointmentId}`).getByRole("button", { name: "Checkout", exact: true });
      await expect(checkout).toBeVisible();
      // Pressed in the page itself, in the first frame after "Checking price…", because a press sent from here could already be too late.
      const early = page.evaluate(() => new Promise<string>((done, fail) => {
        const end = Date.now() + 15_000;
        let checking = false;
        const look = () => {
          const button = document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]');
          const words = button?.textContent ?? "";
          if (words === "Checking price…") checking = true;
          else if (button && checking) { button.click(); done(words); return; }
          if (Date.now() > end) fail(new Error(`the button never changed: ${words}`));
          else requestAnimationFrame(look);
        };
        look();
      }));
      await checkout.click();
      await early;
      const dialog = page.getByRole("alertdialog");
      const line = dialog.getByText(REFUSED, { exact: true });
      await expect(line).toBeVisible();
      await expect(line).toBeInViewport();
      expect(await statusOf(appointmentId)).toBe("confirmed");
      expect(await records(appointmentId)).toEqual([]);

      await dialog.getByTestId("settlement-open-paid_cash").click();
      await expect(line).toHaveCount(0);
      await dialog.getByRole("button", { name: "Record $90.00 CAD", exact: true }).click();
      await expect.poll(async () => (await records(appointmentId)).length).toBe(1);
      expect(await statusOf(appointmentId)).toBe("completed");
    });
  });
}
