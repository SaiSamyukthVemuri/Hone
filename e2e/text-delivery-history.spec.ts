import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { getOwnerPractitionerId, seedConfirmedAppointment, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

const view = { viewport: { width: 820, height: 1180 }, hasTouch: true };
test.use({ ...view, trace: "off", screenshot: "off", video: "off" });

async function attempts(seed: E2eSeed) {
  const client = randomUUID();
  await sql("insert into public.clients(id,studio_id,name,email) values($1,$2,$3,$4)",
    [client, seed.studioId, "Private fictional person", seed.clientEmail]);
  const start = Date.now() + 72 * 3_600_000;
  const appointment = await seedConfirmedAppointment(seed.studioId, await getOwnerPractitionerId(seed.studioId),
    client, new Date(start).toISOString(), new Date(start + 3_600_000).toISOString());
  await sql(`insert into public.sms_outbound_messages(studio_id,purpose,appointment_id,status,skip_reason)
    select $1,'appointment_reminder_2h',$2,'skipped','no_consent' from generate_series(1,20)`, [seed.studioId,appointment]);
  const msg = (await sql<{ id: string }>("select public.begin_appointment_sms_message($1,$2,'appointment_confirmation') as id",
    [seed.studioId,appointment]))[0]!.id;
  const sid = "SM" + randomUUID().replaceAll("-", "");
  await sql("select public.settle_sms_message($1,'accepted',$2,null,null)", [msg,sid]);
  await sql(`insert into public.email_outbound_messages(studio_id,purpose,appointment_id,status)
    values ($1,'appointment_confirmation',$2,'unknown')`, [seed.studioId,appointment]);
  return { msg, sid, hidden: [client, appointment, msg, sid, seed.clientEmail, "Private fictional person", "30034", "no_consent"] };
}

async function open(page: Page, seed: E2eSeed) {
  await loginAsOwner(page, seed);
  await page.goto(TEXTING_SETUP);
  const panel = page.getByTestId("owner-delivery-history");
  await panel.getByText("View delivery history", { exact: true }).click();
  return panel;
}

test("only the signed-in owner sees the studio’s bounded delivery outcomes and viewing never resends",
  { tag: "@exclusive" }, async ({ baseURL, page, browser }, info) => {
    test.setTimeout(150_000);
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || baseURL !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN ||
        ![E2E_APP_ORIGIN, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_DB_URL].every(isLoopbackUrl) ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG) {
      throw new Error("Delivery history requires the local stack with both fake transports.");
    }
    const sms = markTwilioEgress();
    const mail = markResendLedger();
    const seed = await seedE2eStudio();
    const other = await seedE2eStudio();
    const member = await seedE2eMember(seed);
    const { msg, sid, hidden } = await attempts(seed);
    const panel = await open(page, seed);
    await expect(panel.getByRole("listitem")).toHaveCount(1);
    await expect(panel.getByText("Outcome unknown", { exact: true })).toBeVisible();
    await expect(panel.getByText(/Don’t send another copy/)).toBeVisible();
    await expect(panel.getByText(/can’t match texts to emails, even at the same time/)).toBeVisible();
    for (const [status, expected] of [["undelivered", "updated"], ["undelivered", "stale"], ["delivered", "stale"]]) {
      expect(await sql("select result,status from public.record_sms_delivery_status($1,$2,$3,$4)",
        [msg,sid,status,status === "delivered" ? null : 30034])).toEqual([{ result: expected, status: "undelivered" }]);
    }
    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await expect(panel.getByText("Not delivered", { exact: true })).toBeVisible();
    await expect(panel.getByText(/A US carrier blocked/)).toBeVisible();
    const text = panel.getByRole("listitem").filter({ hasText: "Not delivered" });
    await expect(text).toContainText("Email status can’t be matched to this text");
    await expect(text).toContainText("Don’t resend this message");
    await expect(panel.getByRole("listitem").filter({ hasText: "Outcome unknown" })).toContainText("Don’t send another copy");
    await expect(panel.locator("li button, li a")).toHaveCount(0);
    await expect(panel.getByText("Outcome unknown", { exact: true })).toBeVisible();
    const privateDataVisible = async () => {
      const markup = await panel.innerHTML();
      return hidden.some(value => markup.includes(value));
    };
    expect(await privateDataVisible()).toBe(false);
    await panel.getByRole("button", { name: "All attempts" }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(20);
    await panel.getByRole("button", { name: "Older attempts" }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await expect(panel.getByText("Skipped", { exact: true })).toHaveCount(2);
    expect(await privateDataVisible()).toBe(false);
    await panel.getByRole("button", { name: "Newer attempts" }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(20);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const staff = await browser.newContext({ baseURL, ...view });
    const another = await browser.newContext({ baseURL, ...view });
    try {
      const colleague = await staff.newPage();
      await loginByMagicLink(colleague, member.email);
      await colleague.goto(TEXTING_SETUP);
      await expect(colleague.getByTestId("owner-only-denied")).toBeVisible();
      await expect(colleague.getByTestId("owner-delivery-history")).toHaveCount(0);
      const empty = await open(await another.newPage(), other);
      await expect(empty.getByText("No recorded delivery issues on this page.")).toBeVisible();
      await empty.getByRole("button", { name: "All attempts" }).click();
      await expect(empty.getByText("No recorded attempts on this page.")).toBeVisible();
    } finally {
      await staff.close();
      await another.close();
    }
    expect(readTwilioEgress(sms).filter(row => row.kind !== "stop_read").length).toBe(0);
    expect(readResendLedger(mail, { to: seed.clientEmail }).length).toBe(0);
    expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id=$1", [seed.studioId])).toEqual([{ n: 21 }]);
    expect(await sql("select status from public.email_outbound_messages where studio_id=$1", [seed.studioId])).toEqual([{ status: "unknown" }]);
  });
