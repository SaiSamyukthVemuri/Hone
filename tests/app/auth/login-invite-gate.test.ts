import { beforeEach, describe, expect, it, vi } from "vitest";

// What the practitioner sign-in request does with the invitation lookup's answer. The lookup itself is proved against real PostgREST in
// tests/db/pending-invitation-lookup.db.test.ts; here it is stubbed so each outcome can be forced.
const h = vi.hoisted(() => ({ lookup: vi.fn(), signInWithOtp: vi.fn() }));

vi.mock("@/lib/auth/pending-invitation-lookup", () => ({ findPendingInvitationId: h.lookup }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithOtp: h.signInWithOtp } }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.test" }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, delete: () => {} }) }));

import { requestPractitionerMagicLinkAction } from "@/app/(auth)/login/actions";

function otpCall() {
  return h.signInWithOtp.mock.calls[0]?.[0] as { email: string; options: { shouldCreateUser: boolean } } | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.signInWithOtp.mockResolvedValue({ error: null });
});

describe("practitioner sign-in request: invitation-gated account creation", () => {
  it("an invited address may create its account", async () => {
    h.lookup.mockResolvedValue({ id: "invite-1", failed: false });
    expect(await requestPractitionerMagicLinkAction("  Jane.Doe@Example.com ")).toEqual({ ok: true });
    expect(h.lookup).toHaveBeenCalledWith(expect.anything(), "jane.doe@example.com");
    expect(otpCall()).toMatchObject({ email: "jane.doe@example.com", options: { shouldCreateUser: true } });
  });

  it("an address with no invitation gets a link only if it already has an account, and the same answer", async () => {
    h.lookup.mockResolvedValue({ id: null, failed: false });
    expect(await requestPractitionerMagicLinkAction("j*@example.com")).toEqual({ ok: true });
    expect(otpCall()?.options.shouldCreateUser).toBe(false);
  });

  it("a failed lookup never allows account creation but still sends existing practitioners their link", async () => {
    h.lookup.mockResolvedValue({ id: null, failed: true });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    expect(otpCall()?.options.shouldCreateUser).toBe(false);
  });

  it("the provider's no-account refusal reads the same as success", async () => {
    h.lookup.mockResolvedValue({ id: null, failed: false });
    h.signInWithOtp.mockResolvedValue({ error: { message: "Signups not allowed for otp" } });
    expect(await requestPractitionerMagicLinkAction("nobody@example.com")).toEqual({ ok: true });
  });
});
