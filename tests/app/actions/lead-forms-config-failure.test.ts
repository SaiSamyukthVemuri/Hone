import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
const schedule = vi.fn();
const admin = vi.hoisted(() => ({ throws: true, rpc: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (admin.throws) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
    return { rpc: admin.rpc };
  },
}));
vi.mock("@/lib/platform-leads/alert-delivery", () => ({ schedulePlatformLeadAlert: (id: string) => schedule(id) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitWaitlistSubmit: async () => ({ allowed: true }),
  limitDemoRequestSubmit: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "limited",
}));
import { submitDemoRequest } from "@/app/actions/demo";
import { submitWaitlistEntry } from "@/app/actions/waitlist";
const DEMO = {
  submissionId: "11111111-1111-4111-8111-111111111111",
  name: "Avery Lead",
  email: "avery@example.test",
  practice_name: "Maple Clinic",
  location: "",
  practice_type: "" as const,
  practitioner_count: "" as const,
  current_tool: "",
  notes: "",
};
beforeEach(() => {
  schedule.mockReset();
  admin.rpc.mockReset();
  admin.throws = true;
});
describe("service-role configuration missing", () => {
  it("the demo form answers its generic failure, saves nothing and schedules nothing", async () => {
    const out = await submitDemoRequest(DEMO);
    expect(out).toMatchObject({ ok: false });
    expect((out as { error: string }).error).toMatch(/didn't send/i);
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });
  it("the early-access form answers its generic failure and schedules nothing", async () => {
    expect(await submitWaitlistEntry("a@b.co")).toEqual({
      ok: false,
      error: "Something went wrong. Try again in a moment.",
    });
    expect(schedule).not.toHaveBeenCalled();
  });
  it("a command that throws (not just returns an error) is the same generic failure", async () => {
    admin.throws = false;
    admin.rpc.mockRejectedValue(new Error("fetch failed"));
    expect(await submitDemoRequest(DEMO)).toMatchObject({ ok: false });
    expect(await submitWaitlistEntry("a@b.co")).toMatchObject({ ok: false });
    expect(schedule).not.toHaveBeenCalled();
  });
  it("with configuration present, a recorded lead still schedules exactly one alert (the wrapper changed nothing)", async () => {
    admin.throws = false;
    admin.rpc.mockResolvedValue({ data: [{ result: "recorded", alert_id: "alert-1" }], error: null });
    expect(await submitDemoRequest(DEMO)).toMatchObject({ ok: true });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith("alert-1");
  });
});

it("[seed 6601] a lost demo response and concurrent tabs schedule one alert per intent", async () => {
  admin.throws = false;
  const leads = new Map<string, unknown>();
  admin.rpc.mockImplementation(async (name, args) => {
    expect(name).toBe("record_platform_demo_request");
    const id = args.p_request_id;
    expect(id).toBeTruthy();
    if (leads.has(id)) {
      if (JSON.stringify(leads.get(id)) !== JSON.stringify(args)) return { error: { code: "HN409" } };
      return { data: [{ result: "duplicate", alert_id: null }] };
    }
    leads.set(id, args);
    return { data: [{ result: "recorded", alert_id: "alert-" + leads.size }] };
  });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) + 6601 });
  try {
    const invoke = () => submitDemoRequest({ ...DEMO });
    expect(await replayPair(invoke)).toEqual([{ ok: true }, { ok: true }]);
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(await invoke()).toEqual({ ok: true });
    expect(await submitDemoRequest({ ...DEMO, notes: "changed" })).toMatchObject({ ok: false, error: expect.stringMatching(/different/) });
    expect(await submitDemoRequest({ ...DEMO, submissionId: undefined })).toMatchObject({ ok: false });
    expect(leads.size).toBe(1);
    expect(schedule.mock.calls).toEqual([["alert-1"]]);
    expect(await submitDemoRequest({ ...DEMO, submissionId: "22222222-2222-4222-8222-222222222222" })).toEqual({ ok: true });
    expect(leads.size).toBe(2);
    expect(schedule.mock.calls).toEqual([["alert-1"], ["alert-2"]]);
  } finally {
    vi.useRealTimers();
  }
});

it("[seed 6602] early access normalizes both requests and schedules only the winning alert", async () => {
  admin.throws = false;
  admin.rpc.mockResolvedValueOnce({ data: [{ result: "recorded", alert_id: "alert-1" }] })
    .mockResolvedValue({ data: [{ result: "duplicate", alert_id: null }] });
  expect(await replayPair(() => submitWaitlistEntry(" New@Example.test "))).toEqual([{ ok: true }, { ok: true }]);
  expect(admin.rpc.mock.calls).toEqual(Array(2).fill(["record_platform_early_access_signup", { p_email: "new@example.test" }]));
  expect(schedule.mock.calls).toEqual([["alert-1"]]);
});
