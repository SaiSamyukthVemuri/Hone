import { beforeEach, afterEach, expect, it, vi } from "vitest";

// The test site sends one kind of real email: a "[Test]" subscription email to the one approved inbox. Nothing leaves this test.
const send = vi.hoisted(() => vi.fn(async () => ({ data: { id: "re_1" }, error: null })));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => { throw new Error("nobody is signed in"); } }));

const INBOX = "inbox@owner.example";
const mail = { from: "Hone <hello@hone.care>", to: INBOX as string | string[], subject: "[Test] Your Hone subscription is active", html: "", text: "" };
beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("VERCEL_PROJECT_ID", "prj_9hobrfstLFazRbAr1sGHsfiJLlZl");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://ilchljxdcmizltvnjptz.supabase.co");
  vi.stubEnv("RESEND_API_KEY", "re_unit");
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", INBOX);
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT_ALLOWLIST", INBOX);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  send.mockClear();
});
const go = async (over: Partial<typeof mail> = {}) =>
  (await import("@/lib/email/client")).getResendTransport()!.emails.send({ ...mail, ...over }, { idempotencyKey: "k" });

it("sends it once, with the key that stops a second copy", async () => {
  expect((await go()).error).toBeNull();
  expect((await go({ to: [INBOX] })).error).toBeNull();
  expect(send.mock.calls).toEqual([[mail, { idempotencyKey: "k" }], [{ ...mail, to: [INBOX] }, { idempotencyKey: "k" }]]);
});

it.each([
  ["another address", { to: "client@example.test" }],
  ["a second address beside it", { to: [INBOX, "client@example.test"] }],
  ["an email without the mark", { subject: "Your appointment" }],
])("refuses %s", async (_name, over) => {
  expect((await go(over)).error).toMatchObject({ statusCode: 403 });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["HONE_BILLING_TEST_RECIPIENT", ""],
  ["HONE_BILLING_TEST_RECIPIENT_ALLOWLIST", ""],
  ["RESEND_API_KEY", ""],
  ["VERCEL_PROJECT_ID", "prj_other"],
  ["NEXT_PUBLIC_SUPABASE_URL", "https://other.supabase.co"],
])("refuses when %s is %j", async (name, value) => {
  vi.stubEnv(name, value);
  expect((await go()).error).toMatchObject({ statusCode: 403 });
  expect(send).not.toHaveBeenCalled();
});
