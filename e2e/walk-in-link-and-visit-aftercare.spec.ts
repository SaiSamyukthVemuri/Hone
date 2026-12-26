import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { getE2eServiceId, seedE2eDraftElectrolysisSession, seedE2eStudio, seedE2eTodayAppointment, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";

const T = 30_000;
const SIZES = [{ width: 1440, height: 900 }, { width: 820, height: 1180 }, { width: 390, height: 844 }] as const;

async function touchable(page: Page, testId: string) {
  for (const button of await page.getByTestId(testId).getByRole("button").all()) {
    expect((await button.boundingBox())!.height, (await button.textContent()) ?? "").toBeGreaterThanOrEqual(page.viewportSize()!.width < 1000 ? 44 : 32);
  }
}

for (const size of SIZES) {
  test.describe(`${size.width}px`, () => {
    test.use({ viewport: size, hasTouch: size.width < 1000 });

    test("a walk-in chart is linked to its visit once and checked out there", async ({ page }) => {
      const studio = await seedE2eStudio();
      const serviceId = await getE2eServiceId(studio.studioId);
      await sql("update public.services set price_cents = 9000 where id = $1", [serviceId]);
      await sql(
        `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
         values ($1, 'CA', 'cad', 'operator', 'synthetic walk-in checkout')`,
        [studio.studioId],
      );
      const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(studio);
      const other = await seedE2eDraftElectrolysisSession(studio);
      const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId, startsMinutesFromNow: -45, endsMinutesFromNow: -15, withService: true });
      await seedE2eTodayAppointment(studio, { clientId: other.clientId, startsMinutesFromNow: -120, endsMinutesFromNow: -90, withService: true });

      await loginAsOwner(page, studio);
      await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
      const card = page.getByTestId("chart-checkout-unlinked");
      await expect(card.getByRole("heading")).toHaveText("Not linked to a visit", { timeout: T });
      const link = card.getByRole("button", { name: /^Link to today's / });
      await expect(link, "only this client's visit is offered").toHaveCount(1);
      await touchable(page, "chart-checkout-unlinked");
      await page.screenshot({ path: test.info().outputPath("1-not-linked.png") });
      await link.dblclick();
      await expect(card).toHaveCount(0, { timeout: T });
      await expect(page, "a second press does not leave the chart").toHaveURL(new RegExp(`/sessions/${sessionId}`));
      await expect(page.getByRole("button", { name: "Checkout", exact: true }).first()).toBeVisible({ timeout: T });

      const charts = () => sql<{ id: string; appointment_id: string | null }>(
        "select id, appointment_id from public.sessions where client_id = $1 and deleted_at is null", [clientId],
      );
      expect(await charts()).toEqual([{ id: sessionId, appointment_id: appointmentId }]);
      expect(await sql("select id from public.sessions where client_id = $1 and appointment_id is not null", [other.clientId])).toEqual([]);

      await page.getByRole("button", { name: "Checkout", exact: true }).first().click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Cash", exact: true }).click();
      await page.screenshot({ path: test.info().outputPath("2-checkout.png") });
      const record = dialog.getByRole("button", { name: "Record $90.00 CAD", exact: true });
      await expect(record).toBeEnabled({ timeout: T });
      await record.dblclick();
      const paid = () => sql("select method, amount_cents from public.appointment_settlements where appointment_id = $1", [appointmentId]);
      await expect.poll(paid, { timeout: T }).toEqual([{ method: "paid_cash", amount_cents: 9000 }]);
      await page.reload();
      await expect(page.getByTestId("visit-state-payment")).toContainText("Paid", { timeout: T });
      expect(await charts()).toHaveLength(1);
      expect(await paid()).toHaveLength(1);
    });

    test("aftercare written or skipped for one visit changes that visit only", async ({ page }) => {
      const studio = await seedE2eStudio();
      await sql("update public.studios set postcare_aftercare_text = 'Usual studio text', postcare_delivery_mode = 'auto_on_complete' where id = $1", [studio.studioId]);
      const serviceId = await getE2eServiceId(studio.studioId);
      const visit = async (minutes: number) => {
        const { clientId } = await seedE2eDraftElectrolysisSession(studio);
        const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId, startsMinutesFromNow: minutes, endsMinutesFromNow: minutes + 30, withService: true });
        const [client] = await sql<{ email: string }>("select email from public.clients where id = $1", [clientId]);
        return { appointmentId, email: client.email };
      };
      const [edited, skipped, usual] = [await visit(-180), await visit(-120), await visit(-60)];
      const typed = `Only for this visit ${randomUUID().slice(0, 8)}`;
      const box = page.getByTestId("visit-aftercare");

      await loginAsOwner(page, studio);
      await page.goto(`/calendar/${edited.appointmentId}`);
      await expect(box, "a consultation is never sent automatically").toContainText("Sends only when you send it. Uses your studio aftercare.", { timeout: T });
      await sql("update public.services set modality = 'electrolysis' where id = $1", [serviceId]);
      await page.reload();
      await expect(box).toContainText("Sends automatically when completed. Uses your studio aftercare.", { timeout: T });
      await touchable(page, "visit-aftercare");
      await box.getByRole("button", { name: "Edit for this visit" }).click();
      await box.getByLabel("Aftercare for this visit").fill(typed);
      await box.getByRole("button", { name: "Save for this visit" }).click();
      await expect(box).toContainText("Uses text written for this visit.", { timeout: T });
      await page.screenshot({ path: test.info().outputPath("3-aftercare-text.png") });

      await page.goto(`/calendar/${skipped.appointmentId}`);
      await box.getByRole("button", { name: "Skip automatic send" }).click();
      await expect(box).toContainText("Automatic send skipped for this visit.", { timeout: T });

      const saved = await sql<{ id: string; text: string | null; skipped: boolean }>(
        "select id, postcare_override_text as text, postcare_skipped_at is not null as skipped from public.appointments where id = any($1::uuid[])",
        [[edited.appointmentId, skipped.appointmentId, usual.appointmentId]],
      );
      const of = (id: string) => saved.find((row) => row.id === id);
      expect(of(edited.appointmentId)).toMatchObject({ text: typed, skipped: false });
      expect(of(skipped.appointmentId)).toMatchObject({ text: null, skipped: true });
      expect(of(usual.appointmentId)).toMatchObject({ text: null, skipped: false });
      expect(await sql("select postcare_aftercare_text as text, postcare_delivery_mode as mode from public.studios where id = $1", [studio.studioId]))
        .toEqual([{ text: "Usual studio text", mode: "auto_on_complete" }]);

      const mark = markResendLedger();
      for (const { appointmentId } of [edited, skipped, usual]) {
        await page.goto(`/calendar/${appointmentId}`);
        await page.getByTestId("mark-appointment-complete").click();
        await page.getByTestId("confirm-dialog").getByRole("button", { name: /complete/i }).click();
        await expect.poll(async () => (await sql<{ status: string }>("select status from public.appointments where id = $1", [appointmentId]))[0].status, { timeout: T }).toBe("completed");
      }
      const attempts = (id: string) => sql<{ n: number }>("select postcare_email_send_attempts as n from public.appointments where id = $1", [id]).then((rows) => rows[0].n);
      await expect.poll(() => attempts(edited.appointmentId), { timeout: T }).toBe(1);
      await expect.poll(() => attempts(usual.appointmentId), { timeout: T }).toBe(1);
      expect(await attempts(skipped.appointmentId)).toBe(0);
      const aftercare = (to: string) => readResendLedger(mark, { to }).filter((mail) => /aftercare|postcare|after your/i.test(mail.subject));
      expect(aftercare(skipped.email)).toEqual([]);
      for (const mail of aftercare(edited.email).filter((m) => m.text)) expect(mail.text).toContain(typed);
      for (const mail of aftercare(usual.email).filter((m) => m.text)) expect(mail.text).toContain("Usual studio text");
    });
  });
}
