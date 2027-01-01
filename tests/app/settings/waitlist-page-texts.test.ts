import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ session: vi.fn(), attention: vi.fn(), declined: vi.fn() }));
vi.mock("next/headers", async (load) => ({ ...(await load<object>()), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", async (load) => ({ ...(await load<object>()), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/supabase/queries", async (load) => ({ ...(await load<object>()), requirePractitionerWithStudio: h.session }));
vi.mock("@/lib/waitlist/needs-attention", async (load) => ({ ...(await load<object>()), loadNeedsAttention: h.attention }));
vi.mock("@/lib/waitlist/declined-attention", () => ({ loadDeclinedAttention: h.declined }));
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({ estimateWindowCapacityAction: async () => ({ ok: false }) }));
vi.mock("@/app/(app)/settings/waitlist/follow-up-actions", () => ({ markHandledAction: vi.fn(), keepWithdrawalAction: vi.fn(), eraseAnswersAction: vi.fn(), linkAppointmentAction: vi.fn() }));

const SERVICES = [{ id: "22222222-2222-4222-8222-222222222222", name: "Consultation", modality: "consultation", active: true }];
function answering(data: unknown[]): unknown {
  const answer = { data, error: null, count: data.length };
  const chain: unknown = new Proxy(() => undefined, {
    get: (_target, key) => (key === "then" ? (done: (value: unknown) => unknown) => Promise.resolve(answer).then(done) : chain),
    apply: () => chain,
  });
  return chain;
}
const client = () => ({ from: (table: string) => answering(table === "services" ? SERVICES : []), rpc: () => answering([]) });
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));

const { default: WaitlistPage } = await import("@/app/(app)/settings/waitlist/page");

beforeEach(() => {
  h.attention.mockResolvedValue({ kind: "ok", total: 0, shown: [] });
  h.declined.mockResolvedValue({ kind: "ok", total: 0, shown: [], ids: new Set() });
});

describe("the waitlist page's text switch", () => {
  it.each([
    ["a studio from before", "2026-05-01T09:30:00.123456+00:00", true],
    ["a studio from before", "2026-05-01T09:30:00.123456+00:00", false],
    ["a new studio", "2026-12-23T00:00:00+00:00", true],
    ["a new studio", "2026-12-23T00:00:00+00:00", false],
  ])("%s created %s sees the switch as it is stored: %s", async (_name, created_at, on) => {
    h.session.mockResolvedValue({
      practitioner: { id: "p", role: "owner", user_id: "u" },
      studio: { id: "11111111-1111-4111-8111-111111111111", timezone: "UTC", slug: "synthetic", created_at, send_waitlist_invitation_sms: on },
    });
    const html = renderToStaticMarkup(await WaitlistPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('aria-level="2">Waitlist texts</span>');
    const texts = [...html.matchAll(/<input\b[^>]*role="switch"[^>]*>/g)].map(([input]) => input);
    expect(texts.map((input) => /\schecked=/.test(input))).toEqual([on]);
    expect(html).toContain("Turning this on does not send anything by itself.");
    expect(html).not.toMatch(/being prepared/i);
  });
});
