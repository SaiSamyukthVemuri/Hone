import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildStatement } from "@/lib/commercial/statement";

const h = vi.hoisted(() => ({ answers: {} as Record<string, { data: unknown; error?: unknown; count?: number }> }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const query = (name: string) => {
      const result = { error: null, ...(h.answers[name] ?? { data: null }) };
      const chain: unknown = new Proxy({}, {
        get: (_t, prop) => (prop === "then" ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(result).then(ok, no) : () => chain),
      });
      return chain;
    };
    return { from: query, rpc: query };
  },
}));
import { loadOnboardingBoard, loadStudioClasses, loadStudioCommercial } from "@/lib/commercial/server";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", C = "33333333-3333-4333-8333-333333333333", D = "44444444-4444-4444-8444-444444444444";
const row = (studio: string, state: string, over: Record<string, unknown> = {}) => ({
  id: studio, studio_id: studio, version: 1, state, plan: "studio", practitioner_limit: 3, receptionist_limit: 1, arrangement: "complimentary", free_through: null, grace_days: 7,
  statement: buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, true),
  created_at: "2026-12-23T00:00:00Z", created_by_email: "operator@example.test", studios: { name: "Example Studio", owner_email: "owner@example.test" }, ...over,
});

beforeEach(() => { h.answers = {}; vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("what each studio is to Hone", () => {
  it("a paid plan, a canceled one, an agreement, an open offer and an older studio are five different things", async () => {
    h.answers = { hone_studio_subscriptions: { data: [{ studio_id: A, plan: "solo", canceled_at: null }, { studio_id: D, plan: "studio", canceled_at: "2026-12-01T00:00:00Z" }] }, hone_studio_agreements: { data: [row(B, "accepted"), row(C, "sent")] } };
    const of = (await loadStudioClasses())!;
    expect([A, D, B, C, "older"].map((id) => of(id).key)).toEqual(["paid", "canceled", "complimentary", "offer", "none"]);
    expect(of(D).label).toBe("Studio, canceled");
    h.answers.hone_studio_subscriptions = { data: [{ studio_id: D, plan: "studio", canceled_at: "2026-12-01T00:00:00Z" }] };
    h.answers.hone_studio_agreements = { data: [] };
    expect(await loadStudioCommercial(D)).toMatchObject({ paidPlan: null, canceled: { plan: "studio", at: "2026-12-01T00:00:00Z" } });
  });
  it.each(["hone_studio_subscriptions", "hone_studio_agreements"])("%s unreadable: no studio gets a label from half an answer", async (name) => {
    h.answers = { [name]: { data: null, error: { code: "57014" } } };
    expect(await loadStudioClasses()).toBeNull();
    expect(await loadStudioCommercial(A)).toBeNull();
  });
  it("an agreement this code does not know is unreadable, never no subscription", async () => {
    h.answers = { hone_studio_subscriptions: { data: [] }, hone_studio_agreements: { data: [row(B, "accepted", { plan: "enterprise" })] } };
    expect((await loadStudioClasses())!(B).key).toBe("unreadable");
    expect(await loadStudioCommercial(B)).toBeNull();
  });
  it.each(["superseded", "ended"])("an old %s version that cannot be read is named, and the one in force still shows", async (state) => {
    h.answers = { hone_studio_subscriptions: { data: [] }, hone_studio_agreements: { data: [row(B, "accepted", { id: "new", version: 2 }), row(B, state, { id: "old", statement: {} })] } };
    expect(await loadStudioCommercial(B)).toMatchObject({ inForce: { id: "new" }, history: [{ id: "new" }], unreadable: [{ id: "old", version: 1, state }] });
  });
  it.each(["accepted", "sent"])("a version that still counts (%s) and cannot be read makes the whole answer unreadable", async (state) => {
    h.answers = { hone_studio_subscriptions: { data: [] }, hone_studio_agreements: { data: [row(B, state, { statement: {} })] } };
    expect(await loadStudioCommercial(B)).toBeNull();
  });
});

describe("the Onboarding page", () => {
  it("separates waiting from accepted, with the newest email", async () => {
    h.answers = {
      hone_studio_drafts: { data: [] }, hone_studio_agreements: { data: [row(B, "accepted"), row(C, "sent")], count: 2 }, pending_invitations: { data: [{ studio_id: C, expires_at: "2027-01-06T00:00:00Z" }] },
      hone_studio_messages: { data: [{ id: "new", studio_id: C, state: "uncertain" }, { id: "old", studio_id: C, state: "sent" }] },
    };
    const board = await loadOnboardingBoard();
    expect(board.accepted.map((r) => r.studioId)).toEqual([B]);
    expect(board.waiting).toMatchObject([{ studioId: C, invitedUntil: "2027-01-06T00:00:00Z", message: { id: "new", state: "uncertain" } }]);
  });
  it("one agreement this code cannot read stays in the list as unreadable, and the others still show", async () => {
    h.answers = { hone_studio_agreements: { data: [row(B, "accepted", { statement: {} }), row(C, "sent")], count: 2 } };
    const board = await loadOnboardingBoard();
    expect(board.accepted).toMatchObject([{ studioId: B, name: "Example Studio", agreement: null }]);
    expect(board.waiting).toMatchObject([{ studioId: C, agreement: { state: "sent" } }]);
  });
  it("a failed read is an error, never an empty page", async () => {
    h.answers = { hone_studio_agreements: { data: null, error: { code: "57014" } } };
    await expect(loadOnboardingBoard()).rejects.toThrow("db_error");
  });
});
