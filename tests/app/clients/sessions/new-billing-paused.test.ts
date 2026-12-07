import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-89 (launch): a paused studio's new chart used to THROW the pause message from the server action, and production
// builds replace a thrown server-action message with a generic error page. The action now RETURNS a typed refusal that
// the chart picker renders as text: the owner is pointed to billing, staff to the studio owner.
const runtime = vi.hoisted(() => ({
  role: "owner",
  rpc: vi.fn(),
  state: null as unknown,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [runtime.state, vi.fn()],
}));
vi.mock("react-dom", async (original) => ({
  ...(await original<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: false, data: null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/observability/perf-timing", () => ({ timed: async (_n: string, fn: () => unknown) => fn(), startPerfSpan: () => ({ end: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: runtime.rpc,
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { id: APPOINTMENT, studio_id: "studio", client_id: CLIENT, practitioner_id: "practitioner" }, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "practitioner", role: runtime.role, active: true },
    studio: { id: "studio" },
  }),
}));

import { startSessionAction } from "@/app/(app)/clients/[id]/sessions/new/actions";
import { ModalityPicker } from "@/app/(app)/clients/[id]/sessions/new/ModalityPicker";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const APPOINTMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";
const OWNER_CANCELED =
  "New bookings and chart entries are paused because your Hone subscription was canceled. Open Settings, Subscription to restart it.";
const STAFF = "Hone can't add new records right now. Please ask the studio owner.";

function form(appointmentId?: string) {
  const f = new FormData();
  f.set("client_id", CLIENT);
  f.set("modality", "electrolysis");
  if (appointmentId) f.set("appointment_id", appointmentId);
  return f;
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  runtime.role = "owner";
  runtime.state = null;
});

describe("starting a chart while the studio is paused", () => {
  it.each([
    ["subscription_payment_required", OWNER],
    ["ERROR: subscription_payment_required (P0001)", OWNER],
    ["subscription_canceled", OWNER_CANCELED],
  ])("%s is returned to the owner as the pause refusal, never thrown", async (message, text) => {
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message } });
    await expect(startSessionAction(form())).resolves.toEqual({
      ok: false, reason: "billing_paused", message: text, billingHref: "/settings/subscription",
    });
  });

  it("a canceled studio's owner is told to restart, never to pay, matching the Subscription page's Restart", async () => {
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "subscription_canceled" } });
    const r = await startSessionAction(form());
    expect(r?.message).toMatch(/restart/i);
    expect(r?.message).not.toMatch(/\bpai?d?\b|\bpay\b/i);
  });

  it.each(["subscription_canceled", "subscription_payment_required"])("staff get the same staff wording for %s", async (message) => {
    runtime.role = "practitioner";
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message } });
    expect((await startSessionAction(form()))?.message).toBe(STAFF);
  });

  it.each(["practitioner", "receptionist"])("a %s gets the staff wording and no billing link, also from an appointment", async (role) => {
    runtime.role = role;
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "subscription_payment_required" } });
    for (const f of [form(), form(APPOINTMENT)]) {
      await expect(startSessionAction(f)).resolves.toEqual({ ok: false, reason: "billing_paused", message: STAFF, billingHref: null });
    }
  });

  it("any other start failure still fails as before", async () => {
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "something else" } });
    await expect(startSessionAction(form())).rejects.toThrow(/^Failed to start session: /);
  });

  it("the chart picker renders the owner's refusal as text, with the way to billing", () => {
    runtime.state = { ok: false, reason: "billing_paused", message: OWNER, billingHref: "/settings/subscription" };
    const html = renderToStaticMarkup(createElement(ModalityPicker, { clientId: CLIENT, appointmentId: null }));
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain(OWNER);
    expect(html).toContain('href="/settings/subscription"');
    expect(text(html)).not.toMatch(/something went wrong/i);
  });

  it("the chart picker renders the staff refusal as text, with no billing words or link", () => {
    runtime.state = { ok: false, reason: "billing_paused", message: STAFF, billingHref: null };
    const html = renderToStaticMarkup(createElement(ModalityPicker, { clientId: CLIENT, appointmentId: APPOINTMENT }));
    expect(text(html)).toContain(STAFF);
    expect(html).not.toContain("/settings/subscription");
    expect(text(html)).not.toMatch(/subscription|payment|billing/i);
  });

  it("with no refusal the picker shows no notice", () => {
    const html = renderToStaticMarkup(createElement(ModalityPicker, { clientId: CLIENT, appointmentId: null }));
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('name="modality"');
  });
});
