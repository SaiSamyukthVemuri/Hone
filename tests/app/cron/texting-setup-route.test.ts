import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ armed: true, order: [] as string[], sweeps: [] as Array<Record<string, unknown>>, numbers: { failed: 0, read_failed: false }, emails: { sent: 1, ok: true }, countries: ["US"] as string[], asked: [] as unknown[] }));
vi.mock("@/lib/sms/setup-availability", () => ({ textingReminderCountries: () => h.countries }));
vi.mock("@/lib/sms/provider", () => ({ campaignStatusReaderFor: () => null }));
vi.mock("@/lib/sms/twilio-account", () => ({ legacyCredentials: () => null, honeParentCredentials: () => (h.armed ? {} : null) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sms/campaign-binding-sync", () => ({ syncCampaignBindings: async (args: Record<string, unknown>) => (h.order.push("numbers"), h.sweeps.push(args), h.numbers) }));
vi.mock("@/lib/email/send-texting-email", () => ({ sendTextingEmails: async (input: unknown) => (h.order.push("emails"), h.asked.push(input), h.emails) }));
const { GET } = await import("@/app/api/cron/texting-setup/route");
const SECRET = "texting-setup-route-test-secret";
const get = (auth?: string) => GET(new Request("http://localhost/api/cron/texting-setup", { headers: auth ? { authorization: auth } : {} }));
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  Object.assign(h, { armed: true, order: [], sweeps: [], numbers: { failed: 0, read_failed: false }, emails: { sent: 1, ok: true }, countries: ["US"], asked: [] });
});
afterEach(() => vi.unstubAllEnvs());

describe("texting-setup cron", () => {
  it("refuses without the cron bearer and does nothing", async () => {
    expect([(await get()).status, (await get("Bearer wrong")).status]).toEqual([401, 401]);
    expect(h.order).toEqual([]);
  });
  it("asks only about numbers that wait, and only then sends emails, so texting never waits for an email", async () => {
    expect((await get(`Bearer ${SECRET}`)).status).toBe(200);
    expect(h.order).toEqual(["numbers", "emails"]);
    expect(h.sweeps[0]).toMatchObject({ onlyWaiting: true });
  });
  it.each([[["US", "CA"]], [[]]])("reminds owners only in the countries whose set-up is open in this deployment: %j", async (countries) => {
    h.countries = countries;
    await get(`Bearer ${SECRET}`);
    expect(h.asked).toEqual([{ studioId: null, reminders: countries }]);
  });
  it("asks Twilio nothing without an account", async () => {
    h.armed = false;
    expect(await (await get(`Bearer ${SECRET}`)).json()).toEqual({ ok: true, numbers: null, emails: { sent: 1, ok: true } });
    expect(h.sweeps).toEqual([]);
  });
  it.each<[string, () => void]>([
    ["a number could not be read", () => { h.numbers.failed = 1; }],
    ["the list could not be read", () => { h.numbers.read_failed = true; }],
    ["an email failed", () => { h.emails = { sent: 0, ok: false }; }],
  ])("answers 500 when %s", async (_name, fail) => {
    fail();
    expect((await get(`Bearer ${SECRET}`)).status).toBe(500);
  });
});
