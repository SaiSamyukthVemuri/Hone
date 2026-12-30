import { deploymentSchedules } from "@/tests/helpers/kappa-targets";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
const text = (f: string) => readFileSync(f, "utf8");
const plain = (s: string) => s.replace(/&rsquo;/g, "'").replace(/\s+/g, " ");
describe("the owner test-number verification record", () => {
  const page = plain(text("app/privacy/page.tsx"));
  it("is not on /privacy while no studio can be asked for a test number: an own number is toll-free only, which gets no test text", () => {
    expect(["US", "CA", null].map((country) => ownNumberPath(country))).toEqual(["toll_free", null, null]);
    expect(page).not.toMatch(/Twilio Verify|test text/);
  });
  it("the stated limits match the code: one hour in 0429, and a proposed purge cron that runs every day", () => {
    const sql = text("supabase/migrations/0429_studio_sms_sender_owner_consents.sql");
    expect(sql).toMatch(/delete from public\.studio_sms_sender_test_verifications v\s+where v\.created_at <= pg_catalog\.clock_timestamp\(\) - interval '1 hour'/);
    expect(sql).not.toMatch(/\b(code|attempts?)\s+(text|integer|int)\b/);
    const crons = (deploymentSchedules(text("vercel.json")).proposal as { crons: { path: string; schedule: string }[] }).crons;
    expect(crons.find((c) => c.path === "/api/cron/sms-test-verification-purge")?.schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});
