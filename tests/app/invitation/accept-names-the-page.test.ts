import { beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_POLICY_HEADERS, POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { namingPolicy } from "@/tests/lib/subscriptions/helpers/saved-policy";

// 0664: joining a studio saves the day of the Privacy Policy that was on the page, or nothing at all.
const S = "22222222-2222-4222-8222-222222222222", OFFER = "33333333-3333-4333-8333-333333333333", INVITE = "44444444-4444-4444-8444-444444444444";
const h = vi.hoisted(() => ({ rpc: vi.fn(), client: vi.fn(), days: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("REDIRECT:" + to); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    rpc: async () => ({ data: [{ id: INVITE, studio_name: "Example", role: "practitioner", expires_at: "2099-01-01T00:00:00Z" }], error: null }),
  }),
}));
vi.mock("@/lib/commercial/owner-offers", () => ({ readOwnerOffers: async () => [{ studioId: S, status: "open", agreementId: OFFER }] }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: h.client }));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: vi.fn(), setSelectedStudioId: vi.fn() }));
vi.mock("@/lib/studio/open-studio", () => ({ openStudio: async () => "/dashboard" }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: vi.fn() }));
const { acceptChosenInvitationAction, acceptInvitationAction, acceptOfferAction } = await import("@/app/(auth)/accept-invitation/actions");

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  h.days.mockReturnValue({ terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON });
  h.rpc.mockImplementation(async (fn: string) => ({ data: { status: fn === "accept_studio_offer" ? "accepted" : "linked" }, error: null }));
  h.client.mockImplementation(() => ({ rpc: namingPolicy((name: string, args?: unknown) => h.rpc(name, args), () => h.days()) }));
});

describe.each([
  ["the only invitation", acceptInvitationAction],
  ["a chosen invitation", acceptChosenInvitationAction],
  ["a studio agreement", acceptOfferAction],
])("%s", (_name, accept) => {
  const form = (consent: string | null) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ studio: S, agreement_id: OFFER, invitation_id: INVITE })) data.set(name, value);
    if (consent !== null) data.set("consent", consent);
    return data;
  };

  it("is saved with the header of the page's own text", async () => {
    await expect(accept(null, form(POLICY_ACCEPTED))).rejects.toThrow("REDIRECT:/dashboard");
    expect(h.client.mock.calls).toEqual([[CURRENT_POLICY_HEADERS]]);
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });

  it.each(["on", "true", POLICY_PUBLISHED_ON, "2099-01-01.2099-01-01"])("a page that agreed to %s is asked to reload, and nothing is saved", async (consent) => {
    expect((await accept(null, form(consent)))?.error).toContain("Refresh the page, read the current version, then confirm again.");
    expect(h.client).not.toHaveBeenCalled();
  });

  it("without the tick, asks for it", async () => {
    expect((await accept(null, form(null)))?.error).toContain("Please confirm");
    expect(h.client).not.toHaveBeenCalled();
  });

  it("a database that would save another day: nothing is saved, and the person is told so", async () => {
    h.days.mockReturnValue({ terms: POLICY_PUBLISHED_ON, privacy: POLICY_PUBLISHED_ON });
    expect((await accept(null, form(POLICY_ACCEPTED)))?.error).toContain("Nothing was saved");
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
