import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  state: vi.fn(), read: vi.fn(), profile: vi.fn(), tollFree: vi.fn(), current: vi.fn(), country: vi.fn(), limit: vi.fn(),
  cookie: undefined as string | undefined, set: vi.fn(),
}));
vi.mock("@/lib/sms/kappa-real-form", () => ({ realFormState: m.state, readRealAccount: m.read, openProfileForm: m.profile, openTollFreeForm: m.tollFree }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: m.limit }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: () => (m.cookie === undefined ? undefined : { value: m.cookie }),
    set: (name: string, value: string, options: object) => { m.cookie = value; m.set(name, options); },
  }),
}));
const { openRealFormAction, readRealAccountAction } = await import("@/app/(app)/settings/integrations/text-messaging/kappa-real-form-actions");

const setup = { studioId: "studio-1" };
const PHONE = "+18445550142";
beforeEach(() => {
  for (const f of [m.state, m.read, m.profile, m.tollFree, m.current, m.country, m.limit, m.set]) f.mockReset();
  m.cookie = undefined;
  m.state.mockReturnValue({ kind: "ready", setup });
  m.current.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio-1" } });
  m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US" } });
  m.limit.mockResolvedValue({ allowed: true });
  m.read.mockResolvedValue({ ok: true, account: {} });
  m.profile.mockResolvedValue({ ok: true, sessionId: "i", sessionToken: "t", customerId: "draft-1" });
  m.tollFree.mockResolvedValue({ ok: true, sessionId: "i2", sessionToken: "t2" });
});
const nothingAsked = () => {
  for (const f of [m.read, m.profile, m.tollFree]) expect(f).not.toHaveBeenCalled();
};

describe("who can open Twilio's real form on Kappa", () => {
  it.each([
    ["switched off", () => m.state.mockReturnValue({ kind: "off" })],
    ["a missing value", () => m.state.mockReturnValue({ kind: "incomplete", names: [] })],
    ["the same account", () => m.state.mockReturnValue({ kind: "same_account" })],
    ["another studio", () => m.current.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio-2" } })],
    ["not the owner", () => m.current.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: "studio-1" } })],
    ["a Canadian studio", () => m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "CA" } })],
    ["no known country", () => m.country.mockResolvedValue({ ok: false })],
  ])("%s: refused before Twilio is asked anything", async (_name, arrange) => {
    arrange();
    for (const out of [await readRealAccountAction(), await openRealFormAction("profile"), await openRealFormAction({ tollFreeNumber: PHONE })]) expect(out.ok).toBe(false);
    nothingAsked();
  });
});

describe("one press, one session", () => {
  it("the second opening goes on with the same draft, and the reply never carries it", async () => {
    expect(await openRealFormAction("profile")).toEqual({ ok: true, sessionId: "i", sessionToken: "t", left: 9 });
    expect(m.set).toHaveBeenCalledWith("kappa_real_form", expect.objectContaining({ httpOnly: true, secure: true, sameSite: "strict", path: "/settings/integrations/text-messaging" }));
    await openRealFormAction("profile");
    expect(m.profile.mock.calls.map((c) => c[1])).toEqual([null, "draft-1"]);
  });
  it("each form closes after ten openings, and the other still opens", async () => {
    m.cookie = JSON.stringify({ draft: "draft-1", opened: { profile: 10 } });
    expect(await openRealFormAction("profile")).toMatchObject({ ok: false, message: expect.stringContaining("opened 10 times") });
    expect(m.profile).not.toHaveBeenCalled();
    expect(await openRealFormAction({ tollFreeNumber: PHONE })).toMatchObject({ ok: true, left: 9 });
    expect(JSON.parse(m.cookie!)).toEqual({ draft: "draft-1", opened: { profile: 10, [PHONE]: 1 } });
  });
  it("the shared limiter, a refusal and nonsense use up nothing", async () => {
    m.limit.mockResolvedValueOnce({ allowed: false });
    expect((await openRealFormAction("profile")).ok).toBe(false);
    nothingAsked();
    m.profile.mockResolvedValueOnce({ ok: false, reason: "form_refused", status: 400, code: 21653 });
    expect(await openRealFormAction("profile")).toEqual({ ok: false, message: "Twilio did not open the form. (Twilio's answer: 400, code 21653)" });
    expect((await openRealFormAction({} as never)).ok).toBe(false);
    expect(m.set).not.toHaveBeenCalled();
    m.cookie = "not json";
    expect(await openRealFormAction("profile")).toMatchObject({ ok: true, left: 9 });
  });
});
