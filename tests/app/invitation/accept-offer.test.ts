import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildStatement } from "@/lib/commercial/statement";

const S = "11111111-1111-4111-8111-111111111111", T = "22222222-2222-4222-8222-222222222222";
const INVITE = "33333333-3333-4333-8333-333333333333", OFFER = "44444444-4444-4444-8444-444444444444", OLD = "55555555-5555-4555-8555-555555555555";
const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  offers: { data: [] as unknown, error: null as unknown },
  invites: [] as unknown[],
  accept: { data: null as unknown, error: null as unknown },
  adminCalls: [] as { fn: string; args: Record<string, unknown> }[],
  alerts: vi.fn(),
  selected: [] as string[],
  member: { id: "p1" } as { id: string } | null,
  studios: [] as unknown[],
  admin: false,
}));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => h.studios }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("REDIRECT:" + to); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.user } }) },
    from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.member, error: null }) }; return q; },
    rpc: async (fn: string) => {
      if (fn === "my_studio_offers") return h.offers;
      if (fn === "my_pending_invitations") return { data: h.invites, error: null };
      return { data: { status: h.invites.length === 0 ? "none" : h.invites.length === 1 ? "ok" : "ambiguous", studio_name: "Example Studio", role: "owner" }, error: null };
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.adminCalls.push({ fn, args }); return h.accept; } }) }));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: vi.fn(), setSelectedStudioId: async (id: string) => { h.selected.push(id); } }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: h.alerts }));
vi.mock("@/app/(app)/dashboard/actions", () => ({ signOut: async () => undefined }));
const { default: Page } = await import("@/app/(auth)/accept-invitation/page");
const { acceptOfferAction, acceptChosenInvitationAction } = await import("@/app/(auth)/accept-invitation/actions");

const statement = buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, true);
const later = () => new Date(Date.now() + 86_400_000).toISOString();
const offer = (over: Record<string, unknown> = {}) => ({ studio_id: S, studio_name: "Example Studio", invitation_id: INVITE, status: "open", agreement_id: OFFER, version: 1, statement, expires_at: later(), ...over });
const invite = (id: string, name: string, role = "owner") => ({ id, studio_name: name, role, expires_at: later() });
const page = async (studio?: string) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ studio }) }));
const form = (over: Record<string, string | null> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ consent: "on", agreement_id: OFFER, studio: S, ...over })) if (value !== null) data.set(key, value);
  return data;
};

beforeEach(() => {
  h.user = { id: "user-1", email: "owner@example.test" };
  h.offers = { data: [offer()], error: null };
  h.invites = [invite(INVITE, "Example Studio")];
  h.accept = { data: { status: "accepted", studio_id: S, choose_studio: false }, error: null };
  h.adminCalls = [];
  h.alerts.mockClear();
  h.selected.length = 0;
  h.member = { id: "p1" };
  h.studios = [];
  h.admin = false;
});

describe("the activation page", () => {
  it("shows the exact agreement, with or without the studio in the link", async () => {
    for (const html of [await page(S), await page()]) {
      expect(html).toContain("Activate Example Studio");
      for (const part of [statement.headline, ...statement.sentences.filter((s) => !s.includes("'")), "owner@example.test", "Accept and open my studio"]) expect(html).toContain(part);
      for (const row of statement.rows) expect(html).toContain(row.label);
      expect(html).toContain('value="' + OFFER + '"');
      expect(html).not.toContain("Join Example Studio");
    }
  });
  it("never holds somebody who already has studios or Hone Admin", async () => {
    expect(await page()).not.toContain("answer this invitation later");
    h.studios = [{ studioId: T }];
    expect(await page()).toMatch(/<a href="\/dashboard"[^>]*>Go to your studio<\/a>/);
    h.studios = [{ studioId: T }, { studioId: S }];
    h.admin = true;
    for (const html of [await page(S), await page()]) {
      expect(html).toContain("Accept and open my studio");
      expect(html).toMatch(/<a href="\/dashboard"[^>]*>Go to your studios<\/a>/);
      expect(html).toMatch(/<a href="\/admin"[^>]*>Hone Admin<\/a>/);
    }
  });
  it("without an invitation, offers no invitation to answer later", async () => {
    h.offers.data = [];
    h.invites = [];
    h.studios = [{ studioId: T }];
    const html = await page();
    expect(html).toContain("There is no pending invitation");
    expect(html).not.toContain("answer this invitation later");
  });
  it("opened again after accepting, goes to the studio", async () => {
    h.offers.data = [offer({ status: "accepted" })];
    h.invites = [];
    await expect(page(S)).rejects.toThrow("REDIRECT:/open-studio?studio=" + S);
  });
  it("opened again by somebody who no longer owns the studio, ends on one page that says so", async () => {
    h.member = null;
    h.offers.data = [offer({ status: "accepted" })];
    h.invites = [];
    const html = await page(S);
    expect(html).toContain("This invitation was already used");
    expect(html).toContain("Hone cannot open Example Studio as its owner with owner@example.test.");
    expect(html).toContain("mailto:hello@hone.care");
    expect(html).not.toContain('href="/accept-invitation"');
    // Another open invitation is what sent the two pages round in a circle.
    h.invites = [invite("66666666-6666-4666-8666-666666666666", "Other Studio")];
    expect(await page(S)).toContain('href="/accept-invitation"');
  });
  it("an expired or withdrawn invitation says so, and offers nothing to accept", async () => {
    h.invites = [];
    for (const [status, words] of [["expired", "has expired"], ["withdrawn", "was withdrawn"]]) {
      h.offers.data = [offer({ status })];
      const html = await page(S);
      expect(html).toContain(words);
      expect(html).not.toContain("Accept and open");
    }
  });
  it("signed in with another address: names that address and offers to sign out", async () => {
    h.offers.data = [];
    h.invites = [];
    const html = await page(S);
    expect(html).toContain("owner@example.test");
    expect(html).toContain("Sign out");
  });
  it("a failed read never says that there is no invitation", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.offers = { data: null, error: { code: "57014" } };
    expect(await page(S)).toContain("load your invitation");
    vi.restoreAllMocks();
  });
  it("among several invitations, the one with an agreement is a link to it and never a plain choice", async () => {
    h.invites = [invite(INVITE, "Example Studio"), invite(T, "Other Studio", "practitioner")];
    const html = await page();
    expect(html).toContain("/accept-invitation?studio=" + S);
    expect(html).not.toContain('value="' + INVITE + '"');
    expect(html).toContain('value="' + T + '"');
  });
});

describe("accepting", () => {
  it("passes the session's own user and the version on the screen, then opens that studio", async () => {
    await expect(acceptOfferAction(null, form())).rejects.toThrow("REDIRECT:/dashboard");
    expect(h.selected).toEqual([S]);
    expect(h.adminCalls).toEqual([{ fn: "accept_studio_offer", args: { p_user: "user-1", p_agreement: OFFER } }]);
    expect(h.alerts).toHaveBeenCalledTimes(1);
  });
  it("needs the tick, a session, and an offer of this person's own in the newest version", async () => {
    expect((await acceptOfferAction(null, form({ consent: null })))?.error).toContain("confirm");
    expect((await acceptOfferAction(null, form({ agreement_id: OLD })))?.error).toContain("changed this agreement");
    h.offers.data = [];
    expect((await acceptOfferAction(null, form()))?.error).toContain("no longer be accepted");
    h.user = null;
    await expect(acceptOfferAction(null, form())).rejects.toThrow("REDIRECT:/login");
    expect(h.adminCalls).toEqual([]);
  });
  it("a second click after success opens the studio without a second command", async () => {
    h.offers.data = [offer({ status: "accepted" })];
    await expect(acceptOfferAction(null, form())).rejects.toThrow("REDIRECT:/dashboard");
    expect(h.selected).toEqual([S]);
    expect(h.adminCalls).toEqual([]);
  });
  it.each([["changed", "changed this agreement"], ["expired", "no longer be accepted"], ["withdrawn", "no longer be accepted"]])("the database says %s: nothing opens", async (status, words) => {
    h.accept = { data: { status }, error: null };
    expect((await acceptOfferAction(null, form()))?.error).toContain(words);
    expect(h.alerts).not.toHaveBeenCalled();
  });
  it("the older join command cannot go around the agreement", async () => {
    h.accept = { data: null, error: { code: "HN010", message: "agreement_required" } };
    const data = new FormData();
    data.set("consent", "on");
    data.set("invitation_id", INVITE);
    expect((await acceptChosenInvitationAction(null, data))?.error).toContain("agreement to read first");
  });
});
