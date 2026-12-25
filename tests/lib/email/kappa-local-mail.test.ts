import { afterEach, expect, it, vi } from "vitest";

const inbox = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock("@/lib/email/kappa-inbox", () => ({ inboxTransport: { emails: { send: inbox } }, isSubscriptionTestMail: () => false }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

const message = {
  from: "sender@harness.local",
  to: "success+portal-test@harness.local",
  subject: "Synthetic portal",
  html: "",
  text: "",
};

function arm() {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("RESEND_API_KEY", "re_dummy_resend_key");
  vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
  vi.stubEnv("HONE_E2E_FAKE_RESEND_LEDGER", "");
  vi.stubEnv("HONE_E2E_FAKE_RESEND_MODE", "success");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:57701");
}

it("captures local mail even when the Kappa build has its inbox enabled", async () => {
  arm();
  const client = await import("@/lib/email/client");
  expect(client.resend).toBeNull();
  expect((await client.getResendTransport()!.emails.send(message)).data?.id).toBeTruthy();
  expect(inbox).not.toHaveBeenCalled();
});

it.each([
  ["NEXT_PUBLIC_SUPABASE_URL", "https://example.invalid"],
  ["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:57701@example.invalid"],
  ["RESEND_API_KEY", ""],
  ["HONE_E2E_FAKE_RESEND", ""],
])("retains the restricted inbox outside the harness (%s = %s)", async (key, value) => {
  arm();
  vi.stubEnv(key, value);
  const client = await import("@/lib/email/client");
  expect(client.resend).toBeNull();
  await client.getResendTransport()!.emails.send(message);
  expect(inbox).toHaveBeenCalledOnce();
});

it("refuses a fake transport in deployment", async () => {
  arm();
  vi.stubEnv("VERCEL", "1");
  await expect(import("@/lib/email/client")).rejects.toThrow("must never be set");
});
