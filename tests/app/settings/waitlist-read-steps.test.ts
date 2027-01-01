import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  waiting: [] as Array<() => void>,
  asked: [] as string[],
  failSections: false,
}));
const ENTRY = "33333333-3333-4333-8333-333333333333";
const INVITATION = "44444444-4444-4444-8444-444444444444";
const ROWS: Record<string, unknown[]> = {
  services: [{ id: "22222222-2222-4222-8222-222222222222", name: "Consultation", modality: "consultation", active: true }],
  new_client_waitlist_entries: [{
    id: ENTRY, name: "Synthetic Person", email: "person@example.test", phone: null, joined_at: "2026-10-01T10:00:00Z",
    status: "invited", source: "public_booking", joined_at_provenance: "form", released_at: null,
    sms_consent_at: null, sms_consent_source: null, sms_consent_given_on: null, sms_opted_out_at: null,
  }],
  new_client_waitlist_invitations: [{
    id: INVITATION, entry_id: ENTRY, expires_at: "2099-01-01T00:00:00Z", delivery_disposition: "accepted", declined_at: "2026-10-02T10:00:00Z",
  }],
  read_waitlist_followups: [{
    followup_id: "f1", kind: "decline", entry_id: ENTRY, invitation_id: INVITATION, client_name: "Synthetic Person",
    opened_at: "2026-10-02T10:00:00Z", status: "open",
  }],
};
function answer(name: string) {
  h.asked.push(name);
  const data = ROWS[name] ?? [];
  const result = { data, error: h.failSections && name === "new_client_waitlist_entries" ? { code: "XX000" } : null, count: data.length };
  const node: unknown = new Proxy(function () {}, {
    get: (_t, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            new Promise((done) => h.waiting.push(() => done(result))).then(resolve, reject)
        : node,
    apply: () => node,
  });
  return node;
}
const client = () => ({ from: (table: string) => answer(table), rpc: (fn: string) => answer(fn), auth: { admin: {} } });
vi.mock("server-only", () => ({}));
vi.mock("next/headers", async (orig) => ({ ...(await orig<Record<string, unknown>>()), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: "owner", user_id: "u1" },
    studio: { id: "11111111-1111-4111-8111-111111111111", timezone: "UTC", slug: "synthetic" },
  }),
}));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({
  estimateWindowCapacityAction: async () => {
    await answer("capacity");
    return { ok: false };
  },
}));
vi.mock("@/app/(app)/settings/waitlist/follow-up-actions", () => ({
  markHandledAction: vi.fn(), keepWithdrawalAction: vi.fn(), eraseAnswersAction: vi.fn(), linkAppointmentAction: vi.fn(),
}));
vi.mock("@/lib/waitlist/decline-answers-gate", async (orig) => ({ ...(await orig<Record<string, unknown>>()), waitlistDeclineAnswersEnabled: () => true }));
vi.mock("@/lib/waitlist/times-feedback", async (orig) => ({ ...(await orig<Record<string, unknown>>()), waitlistTimesFeedbackEnabled: () => true }));
const { default: WaitlistPage } = await import("@/app/(app)/settings/waitlist/page");

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
async function open(params: Record<string, string> = {}) {
  let html: string | null = null;
  let failure: unknown = null;
  const done = WaitlistPage({ searchParams: Promise.resolve(params) }).then(
    (page: Parameters<typeof renderToStaticMarkup>[0]) => { html = renderToStaticMarkup(page); },
    (e: unknown) => { failure = e; },
  );
  const steps: string[][] = [];
  let seen = 0;
  for (let i = 0; i < 40; i += 1) {
    await settle();
    if (h.waiting.length === 0) break;
    steps.push(h.asked.slice(seen));
    seen = h.asked.length;
    for (const release of h.waiting.splice(0)) release();
  }
  await done;
  if (failure) throw failure;
  return { html: html as unknown as string, steps };
}
beforeEach(() => {
  h.waiting = [];
  h.asked = [];
  h.failSections = false;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("opening the waitlist asks its independent questions together", () => {
  it("starts every read that needs only the studio or the owner in the first step", async () => {
    const { steps, html } = await open();
    expect(steps[0]).toEqual(expect.arrayContaining([
      "new_client_waitlist_entries", "services", "studios", "read_waitlist_followups",
      "count_waitlist_times_feedback", "waitlist_invitation_booking_counts", "new_client_waitlist_invitations",
    ]));
    expect(html).toContain("Synthetic Person");
    expect(steps).toHaveLength(4);
  });
  it("adds one step for the people who declined", async () => {
    const declined = await open({ view: "declined" });
    expect(declined.html).toContain("Synthetic Person");
    expect(declined.steps).toHaveLength(5);
  });
  it("still refuses to show a list when a section cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.failSections = true;
    const { html } = await open();
    expect(html).toContain("The waitlist could not be loaded.");
    expect(html).not.toContain("Synthetic Person");
  });
});
