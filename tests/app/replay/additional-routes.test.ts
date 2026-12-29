import { afterEach, expect, it, vi } from "vitest";
import { replayPair } from "@/tests/helpers/replay";
import { GET as fees } from "@/app/api/cron/books-stripe-fees/route";
import { GET as photos } from "@/app/api/cron/drain-profile-photo-deletions/route";
import { GET as changes } from "@/app/api/cron/subscription-changes/route";
import { GET as compare } from "@/app/api/cron/subscription-compare/route";
import { GET as emails } from "@/app/api/cron/subscription-emails/route";
import { GET as retention } from "@/app/api/cron/subscription-retention/route";
import { GET as open } from "@/app/(auth)/open-studio/route";

const h = vi.hoisted(() => ({ claim: vi.fn(), selected: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) } }) }));
vi.mock("@/lib/studio/owned-studio", () => ({ STUDIO_ID_SHAPE: /^[a-f0-9-]{36}$/, isActiveStudioOwner: async () => true }));
vi.mock("@/lib/supabase/selected-studio", () => ({ setSelectedStudioId: h.selected }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/practice-finance/stripe-records", () => ({ booksStripeFeesOn: () => true }));
vi.mock("@/lib/practice-finance/stripe-fee-check", () => ({ checkAllStudios: async () => ({ failed: 0, alert_failed: 0, checked: h.claim() }) }));
vi.mock("@/lib/portal/profile-photo", () => ({ drainProfilePhotos: async () => ({ ok: true, removed: h.claim() }) }));
vi.mock("@/lib/subscriptions/subscription-change", () => ({ processSubscriptionChange: async () => h.claim() ? "done" : "idle" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => ({}) }));
vi.mock("@/lib/subscriptions/compare", () => ({ findDifferences: async () => [] }));
vi.mock("@/lib/subscriptions/compare-alert", () => ({ alertDifferences: async () => { h.claim(); return true; } }));
vi.mock("@/lib/subscriptions/key-refusal-alert", () => ({ alertKeyRefusal: vi.fn() }));
vi.mock("@/lib/admin/console-reads", () => ({}));
vi.mock("@/lib/email/send-studio-welcome", () => ({ drainStudioWelcomes: async () => h.claim(), studioWelcomeDeps: () => ({}) }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ drainStudioMessages: async () => 0, studioMailDeps: () => ({}) }));
vi.mock("@/lib/subscriptions/send-notices", () => ({ noticeReceiver: () => null }));
vi.mock("@/lib/subscriptions/paid-studio-alert-server", () => ({ drainPaidSignupAlertWith: () => async () => "none" }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: async (name: string) => {
    if (name !== "purge_abandoned_hone_signups") throw new Error(name);
    return { data: h.claim(), error: null };
  },
}) }));

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it.each([fees, photos, changes, compare, emails, retention].map(handler => ({ handler, name: handler.name })))(
  "cron entry %#: both callers reach the worker when one claim is available",
  async ({ handler }) => {
    vi.stubEnv("CRON_SECRET", "synthetic-cron");
    vi.stubEnv("HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED", "true");
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    h.claim.mockReturnValueOnce(1).mockReturnValue(0);
    const results = await replayPair(() => handler(new Request("https://example.test/api/cron", {
      headers: { authorization: "Bearer synthetic-cron" },
    })));
    expect(results.map(r => r.ok)).toEqual([true, true]);
    expect(h.claim.mock.results.map(r => r.value)).toEqual(handler === changes ? [1, 0, 0] : [1, 0]);
  },
);

it("repeating a studio selection preserves the same cookie and landing", async () => {
  const id = "40e7327f-7dcd-47ea-be78-42a291d30ed2";
  await replayPair(() => open(new Request("https://example.test/open-studio?studio=" + id)));
  expect(h.redirect.mock.calls).toEqual([["/dashboard"], ["/dashboard"]]);
  expect(h.selected.mock.calls).toEqual([[id], [id]]);
});
