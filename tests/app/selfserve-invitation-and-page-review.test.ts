import { replayPair } from "../helpers/replay";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";

// Sam, 7 Dec. AUD1878-06: a pending invitation does not block a self-serve purchase (the database side is
// tests/db/paid-signup-team-invitations-0437.db.test.ts). AUD1878-07: a self-serve studio's booking page is noindex
// until an operator marks it reviewed, on the admin studio page. Synthetic users and studios only.

class Redirected extends Error {}
const S = vi.hoisted(() => ({
  gate: { receptionist: false, receptionistKind: null as "row" | "invitation" | null, ownerInvitationStudio: null },
  claims: 0,
  review: { data: null as null | { reviewed_at: string | null }, error: null as null | { code: string } },
  reviewQuery: [] as Array<[string, unknown]>,
  welcome: { data: [] as Array<{ studio_id: string }> | null, error: null as null | { code: string } },
  welcomeQuery: [] as Array<[string, unknown]>,
  updates: [] as Array<{ values: Record<string, unknown>; filters: Array<[string, unknown]> }>,
  updatedRows: [{ studio_id: "studio-1" }] as Array<{ studio_id: string }>,
  admin: true,
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new Redirected("404");
  },
}));
vi.mock("@/lib/subscriptions/gate-account", () => ({ readGateAccount: async () => S.gate }));
vi.mock("@/lib/subscriptions/plans", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscriptions/plans")>()),
  isSelfServeCheckoutEnabled: () => true,
  billingRuntimeEnabled: () => true,
  checkoutAllowedFor: () => true,
}));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => ({}) }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => S.admin }));
vi.mock("@/lib/audit/admin-actions", () => ({
  logAdminAction: async (e: Record<string, unknown>) => {
    S.audits.push(e);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: "u1", email: "buyer-1@example.test", email_confirmed_at: "2026-12-07T00:00:00Z" } },
      }),
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async () => {
      S.claims += 1;
      return { data: null, error: { message: "stop here" } };
    },
    from: (table: string) => {
      if (table === "studio_welcome_emails") {
        const w = {
          select: () => w,
          eq: (c: string, v: unknown) => (S.welcomeQuery.push([c, v]), w),
          limit: async () => S.welcome,
        };
        return w;
      }
      if (table !== "studio_booking_page_reviews") throw new Error(`unexpected table ${table}`);
      const filters: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (S.reviewQuery.push([c, v]), filters.push([c, v]), q),
        is: (c: string, v: unknown) => (filters.push([c, v]), q),
        maybeSingle: async () => S.review,
        update: (values: Record<string, unknown>) => {
          const u = { values, filters };
          S.updates.push(u);
          return q;
        },
        then: (resolve: (v: unknown) => void) => resolve({ data: S.updatedRows.splice(0), error: null }),
      };
      return q;
    },
  }),
}));

beforeEach(() => {
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  S.gate = { receptionist: false, receptionistKind: null, ownerInvitationStudio: null };
  S.claims = 0;
  S.review = { data: null, error: null };
  S.reviewQuery = [];
  S.welcome = { data: [], error: null };
  S.welcomeQuery = [];
  S.updates = [];
  S.updatedRows = [{ studio_id: "studio-1" }];
  S.admin = true;
  S.audits = [];
});

async function checkout(): Promise<string> {
  const { beginStudioCheckout } = await import("@/app/(auth)/no-access/checkout-action");
  const f = new FormData();
  f.set("plan", "solo");
  f.set("charge_consent", chargeConsentValue("solo"));
  f.set("consent", POLICY_PUBLISHED_ON);
  f.set("country", "US");
  try {
    await beginStudioCheckout(f);
  } catch (e) {
    if (e instanceof Redirected) return e.message;
    throw e;
  }
  return "no redirect";
}

describe("checkout with a pending invitation from a studio", () => {
  it("a pending receptionist invitation does not send the buyer away: the purchase is claimed", async () => {
    S.gate = { receptionist: true, receptionistKind: "invitation", ownerInvitationStudio: null };
    expect(await checkout()).not.toBe("/no-access");
    expect(S.claims).toBe(1);
  });

  it("CONTROL: a receptionist account (a row) is still sent away before any claim", async () => {
    S.gate = { receptionist: true, receptionistKind: "row", ownerInvitationStudio: null };
    expect(await checkout()).toBe("/no-access");
    expect(S.claims).toBe(0);
  });

  it("CONTROL: an unreadable gate still fails closed", async () => {
    S.gate = { receptionist: true, receptionistKind: null, ownerInvitationStudio: null };
    expect(await checkout()).toBe("/no-access");
    expect(S.claims).toBe(0);
  });
});

async function metadata(slug: string) {
  const { generateMetadata } = await import("@/app/book/[slug]/page");
  return generateMetadata({ params: Promise.resolve({ slug }) });
}

describe("a self-serve studio's booking page in search", () => {
  it("is noindex while its review row is unreviewed, looked up by the page's slug", async () => {
    S.review = { data: { reviewed_at: null }, error: null };
    expect(await metadata("studio-abc")).toEqual({ robots: { index: false, follow: false } });
    expect(S.reviewQuery).toEqual([["studios.slug", "studio-abc"]]);
  });

  it("is indexable once reviewed, and for a studio with no review row (operator-made)", async () => {
    S.review = { data: { reviewed_at: "2026-12-07T12:00:00Z" }, error: null };
    expect(await metadata("studio-abc")).toEqual({});
    S.review = { data: null, error: null };
    expect(await metadata("willow")).toEqual({});
  });

  it("an operator-made studio with no review row is indexable, without reading the welcome table the service role cannot read", async () => {
    S.review = { data: null, error: null };
    S.welcome = { data: null, error: { code: "42501" } };
    expect(await metadata("willow")).toEqual({});
    expect(S.welcomeQuery).toEqual([]);
  });

  it("fails closed to noindex when the review cannot be read", async () => {
    S.review = { data: null, error: { code: "XX000" } };
    expect(await metadata("studio-abc")).toEqual({ robots: { index: false, follow: false } });
  });
});

describe("the operator marks a booking page reviewed", () => {
  async function mark() {
    const { markBookingPageReviewedAction } = await import("@/app/admin/studios/[id]/actions");
    const f = new FormData();
    f.set("studio_id", "studio-1");
    await markBookingPageReviewedAction(f);
  }

  it("[seed 7021] two reviews only record one successful transition", async () => {
    await replayPair(mark);
    expect(S.updates).toHaveLength(2);
    expect(S.updates[0]).toEqual(S.updates[1]);
    expect(S.audits.filter(event => event.outcome === "succeeded")).toHaveLength(1);
  });

  it("records who and when on the studio's unreviewed row, and audits it", async () => {
    await mark();
    expect(S.updates).toHaveLength(1);
    expect(S.updates[0].values).toMatchObject({ reviewed_by: "buyer-1@example.test" });
    expect(typeof S.updates[0].values.reviewed_at).toBe("string");
    expect(S.updates[0].filters).toEqual([
      ["studio_id", "studio-1"],
      ["reviewed_at", null],
    ]);
    expect(S.audits).toEqual([expect.objectContaining({ action: "booking_page_reviewed", outcome: "succeeded", studioId: "studio-1" })]);
  });

  it("does not record a review as succeeded when no unreviewed row changed", async () => {
    S.updatedRows = [];
    await mark();
    expect(S.audits).toEqual([
      expect.objectContaining({ action: "booking_page_reviewed", outcome: "blocked", metadata: { reason: "no_unreviewed_row" } }),
    ]);
  });

  it("refuses a non-admin, writes nothing, and audits the refusal", async () => {
    S.admin = false;
    await mark();
    expect(S.updates).toHaveLength(0);
    expect(S.audits).toEqual([expect.objectContaining({ action: "booking_page_reviewed", outcome: "blocked" })]);
  });
});
