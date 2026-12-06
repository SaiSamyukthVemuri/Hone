import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// HON-93 / 0429 (privacy addendum G): /privacy states how long the owner test-number verification record lives, and that matches the
// code: purged an hour after it starts by the next setup or by the daily purge cron, so within about a day.
// Not "at the latest": a failed cron run would make that untrue.

const text = (f: string) => readFileSync(f, "utf8");
const plain = (s: string) => s.replace(/&rsquo;/g, "'").replace(/\s+/g, " ");

describe("the owner test-number verification record on /privacy", () => {
  const page = plain(text("app/privacy/page.tsx"));

  it("says what is kept (a keyed hash and the result, no number, no code) and for how long", () => {
    expect(page).toContain("Twilio Verify texts a code to the number the owner enters for the test text.");
    expect(page).toContain("We keep only a keyed one-way hash of that number and whether it was confirmed, never the number or the code.");
    expect(page).toContain("That record is due for deletion an hour after it starts and is deleted within about a day.");
    expect(page).not.toMatch(/at the latest/);
  });

  it("the stated limits match the code: one hour in 0429, and a purge cron that runs every day", () => {
    const sql = text("supabase/migrations/0429_studio_sms_sender_owner_consents.sql");
    expect(sql).toMatch(/delete from public\.studio_sms_sender_test_verifications v\s+where v\.created_at <= pg_catalog\.clock_timestamp\(\) - interval '1 hour'/);
    expect(sql).not.toMatch(/\b(code|attempts?)\s+(text|integer|int)\b/);
    const crons = (JSON.parse(text("vercel.json")) as { crons: { path: string; schedule: string }[] }).crons;
    // Daily: minute and hour fixed, every day of the month, every month, every weekday.
    expect(crons.find((c) => c.path === "/api/cron/sms-test-verification-purge")?.schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});
