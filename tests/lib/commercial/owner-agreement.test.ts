import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ calls: [] as string[], answers: {} as Record<string, { data: unknown; error: unknown }> }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async (fn: string) => { h.calls.push(fn); return h.answers[fn] ?? { data: null, error: null }; } }) }));
import { renderToStaticMarkup } from "react-dom/server";
import { OwnerFreeTimeNotice } from "@/lib/commercial/OwnerFreeTimeNotice";
import { freeTimeNotice } from "@/lib/commercial/owner-agreement";
import { OwnerBillingNotice } from "@/lib/subscriptions/OwnerBillingNotice";
import { billingLockOwnerMessage, isBillingLockError } from "@/lib/subscriptions/lock-message";
import { getOwnerTeamSeats } from "@/lib/subscriptions/owner-team-seats";

const free = { freeThrough: "2027-06-30", freeEndsAt: "2027-07-01T07:00:00Z", newWorkStopsAt: "2027-07-08T07:00:00Z" };
const at = (iso: string) => freeTimeNotice(free, Date.parse(iso));
const agreement = { plan: "studio", practitioner_limit: 4, practitioner_used: 2, receptionist_limit: 1, receptionist_used: 0, free_through: null, free_ends_at: null, new_work_stops_at: null };

beforeEach(() => { h.calls = []; h.answers = {}; vi.unstubAllEnvs(); });

describe("what the owner is told about free time", () => {
  it("nothing until two weeks before, then the last free day, then the days left, then the pause", () => {
    expect(at("2027-06-17T06:59:00Z")).toBeNull();
    expect(at("2027-06-17T07:00:00Z")).toContain("free through June 30, 2027");
    expect(at("2027-07-01T07:00:00Z")).toContain("stay open through July 7, 2027");
    expect(at("2027-07-08T07:00:00Z")).toContain("are paused");
    expect(at("2027-07-08T07:00:00Z")).toContain("chart visits booked before the pause");
  });
  it("nothing at all for an arrangement without an end", () => {
    expect(freeTimeNotice({ freeThrough: null, freeEndsAt: null, newWorkStopsAt: null }, Date.now())).toBeNull();
  });
  it("the note offers the plan page only when this owner can choose a plan, else the address to write to", async () => {
    h.answers.my_hone_agreement = { data: { ...agreement, free_through: "2026-01-31", free_ends_at: "2026-02-01T08:00:00Z", new_work_stops_at: "2026-02-08T08:00:00Z" }, error: null };
    const note = async (studioId: string) => renderToStaticMarkup(await OwnerFreeTimeNotice({ studioId }));
    const closed = await note("n1");
    expect(closed).toContain("your free time ended on January 31, 2026");
    expect(closed).toContain('href="mailto:hello@hone.care"');
    expect(closed).not.toMatch(/Choose a plan|settings\/subscription/);
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
    expect(await note("n2")).toMatch(/href="\/settings\/subscription"[^>]*>Choose a plan/);
  });
  it("a canceled plan says nothing more once Hone gave free access again", async () => {
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    h.answers.my_hone_billing_status = { data: { plan: "solo", status: "canceled", canceled_at: "2026-12-01T00:00:00Z" }, error: null };
    const note = async (studioId: string) => renderToStaticMarkup(await OwnerBillingNotice({ studioId, timeZone: null }));
    expect(await note("c1")).toContain("Restart subscription");
    h.answers.my_hone_agreement = { data: agreement, error: null };
    expect(await note("c2")).toBe("");
  });
  it("a refused booking names the ended free access and where to go on, never an unpaid bill", () => {
    const error = { message: "free_access_ended" };
    expect(isBillingLockError(error)).toBe(true);
    expect(billingLockOwnerMessage(error)).toMatch(/free access to Hone ended.*Open Settings, Subscription to see how to continue/);
    expect(billingLockOwnerMessage(error)).not.toMatch(/\bpay\b|is paid|canceled/);
  });
});

describe("team seats", () => {
  it("come from the agreement while card billing is off", async () => {
    h.answers.my_hone_agreement = { data: agreement, error: null };
    expect(await getOwnerTeamSeats("s1")).toEqual({ plan: "studio", practitioner_limit: 4, practitioner_used: 2, receptionist_limit: 1, receptionist_used: 0 });
    expect(h.calls).toEqual(["my_hone_agreement"]);
  });
  it("the paid plan's seats count while the subscription decides", async () => {
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    h.answers.my_hone_team_seats = { data: { plan: "solo" }, error: null };
    expect(await getOwnerTeamSeats("s2")).toEqual({ plan: "solo" });
    expect(h.calls).toEqual(["my_hone_agreement", "my_hone_team_seats"]);
  });
  it("free access after a canceled plan has the agreement's seats, not the plan's", async () => {
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    h.answers = { my_hone_team_seats: { data: { plan: "solo" }, error: null }, my_hone_agreement: { data: agreement, error: null } };
    expect(await getOwnerTeamSeats("s6")).toMatchObject({ plan: "studio", practitioner_limit: 4 });
  });
  it("an existing studio has no limits, also before migration 0599, and a failed read is an error, not no limit", async () => {
    expect(await getOwnerTeamSeats("s3")).toBeNull();
    h.answers.my_hone_agreement = { data: null, error: { code: "PGRST202" } };
    expect(await getOwnerTeamSeats("s4")).toBeNull();
    h.answers.my_hone_agreement = { data: null, error: { code: "57014" } };
    await expect(getOwnerTeamSeats("s5")).rejects.toThrow("agreement");
  });
});
