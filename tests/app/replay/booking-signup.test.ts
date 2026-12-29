import { beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { requestBookingSignupAction } from "@/app/book/[slug]/signup-actions";
import { verifyPortalSignupAction } from "@/app/portal/signup/[token]/actions";

const links = new Map<string, Record<string, unknown>>();
const send = vi.fn(async () => ({ ok: true }));
const createSession = vi.fn();
const record = vi.fn();
let consumed = false;

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => ({ id: "studio", name: "Demo", booking_steps_v6_enabled: true }) }));
vi.mock("@/lib/rate-limit/public", () => ({ limitPortalMagicLink: async () => ({ allowed: true }) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: () => send() }));
vi.mock("@/lib/portal/portal-access-gate", () => ({ studioPortalAccess: async () => ({ allowed: true }) }));
vi.mock("@/lib/portal/login-timing", () => ({ waitUntilMinimumElapsed: async () => {} }));
vi.mock("@/lib/portal/access-events", () => ({ logPortalAccessEvent: () => record() }));
vi.mock("@/lib/portal/session", () => ({ createPortalSession: () => createSession(), destroyPortalSession: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  from: (table: string) => ({
    insert: async (row: Record<string, unknown>) => {
      expect(table).toBe("client_portal_signup_links");
      const id = String(row.id ?? crypto.randomUUID());
      if (links.has(id)) return { error: { code: "23505" } };
      links.set(id, row);
      return { error: null };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { slug: "demo" } }) }) }),
  }),
  rpc: async (op: string) => {
    expect(op).toBe("consume_portal_signup_link");
    const result = consumed ? "consumed" : "created";
    consumed = true;
    return { data: { result, client_id: "client", studio_id: "studio" } };
  },
}) }));

beforeEach(() => {
  vi.clearAllMocks();
  links.clear();
  consumed = false;
});

function signup(key?: string, name = "Test") {
  const fd = new FormData();
  for (const [k,v] of Object.entries({ name, email: "person@example.test", slug: "demo", phone: "5550100" })) fd.set(k,v);
  if (key) fd.set("submission_id", key);
  return requestBookingSignupAction(fd);
}

it("seed 6402 sends one link per signup, including lost responses and deliberate resends", async () => {
  expect((await signup()).ok).toBe(false);
  expect(links.size).toBe(0);
  const pair = await replayPair(() => signup("first"));
  expect(pair.every(r => r.ok)).toBe(true);
  expect(links.size).toBe(1);
  await signup("first");
  await signup("first", "Changed");
  expect(send).toHaveBeenCalledTimes(1);
  expect([...links.values()][0].full_name).toBe("Test");
  await signup("second");
  expect(links.size).toBe(2);
  expect(send).toHaveBeenCalledTimes(2);
});

it("seed 6403 creates one portal session and never admits the spent token again", async () => {
  const form = new FormData();
  form.set("token","test");
  const pair = await replayPair(() => verifyPortalSignupAction(form).catch((e: Error) => e.message));
  expect(pair.sort()).toEqual(["/book/demo/visit", "/portal/signup/test?state=used"]);
  expect(createSession).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
});
