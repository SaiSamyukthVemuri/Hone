import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const afterMock = vi.fn();
const captureMock = vi.fn();
const flushMock = vi.fn();
vi.mock("next/server", () => ({
  after: (task: Promise<void>) => afterMock(task),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: `${CONSENT_COOKIE}=${encodeChoice(["analytics"], new Date())}` }),
}));
vi.mock("@/lib/posthog-server", () => ({
  getPostHogClient: () => ({
    capture: captureMock,
    flush: flushMock,
  }),
}));
import { captureServerEvent } from "@/lib/analytics/server";
import { CONSENT_COOKIE, encodeChoice } from "@/lib/tracking-consent/choice";
const SID = "22222222-2222-4222-8222-222222222222";
async function runScheduled(): Promise<void> {
  for (const call of afterMock.mock.calls) await call[0];
  afterMock.mockClear();
}
beforeEach(() => {
  vi.resetAllMocks();
  flushMock.mockResolvedValue(undefined);
});
afterEach(async () => {
  await runScheduled();
});
describe("captureServerEvent — dispatch discipline (scenario 15)", () => {
  it("schedules via after() and does not touch PostHog inline", () => {
    captureServerEvent("client_created");
    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(captureMock).not.toHaveBeenCalled();
  });
  it("hands after() a promise, never a callback (SENTRY-AFTER-01)", () => {
    captureServerEvent("client_created");
    expect(afterMock).toHaveBeenCalledTimes(1);
    for (const [task] of afterMock.mock.calls) {
      expect(typeof task).not.toBe("function");
      expect(task).toBeInstanceOf(Promise);
    }
  });
  it("two events carry different random ids and no person profile, so nobody can link them", async () => {
    captureServerEvent("client_created");
    captureServerEvent("client_created");
    await runScheduled();
    const [first, second] = captureMock.mock.calls.map((c) => c[0]);
    expect(first.distinctId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.distinctId).not.toBe(second.distinctId);
    expect(first.properties).toEqual({ $process_person_profile: false });
  });
  it("allowlists properties and drops unknown keys entirely", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    captureServerEvent("session_started", {
      is_new_session: true,
      studio_id: SID,
      modality: "electrolysis",
      client_name: "Synthia Testcase",
      treatment_note: "synthetic",
    });
    await runScheduled();
    const sent = captureMock.mock.calls[0][0];
    expect(sent.properties).toEqual({ is_new_session: true, $process_person_profile: false });
    expect(JSON.stringify(sent)).not.toContain("Synthia");
    expect(JSON.stringify(sent)).not.toContain("synthetic");
    warn.mockRestore();
  });
});
describe("captureServerEvent — never affects product (scenario 16)", () => {
  it("does not throw when capture or flush fail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    captureMock.mockImplementation(() => {
      throw new Error("capture boom");
    });
    expect(() =>
      captureServerEvent("client_created"),
    ).not.toThrow();
    await expect(runScheduled()).resolves.toBeUndefined();
    captureMock.mockReset();
    flushMock.mockRejectedValue(new Error("network down"));
    captureServerEvent("client_created");
    await expect(runScheduled()).resolves.toBeUndefined();
    warn.mockRestore();
  });
  it("bounds a hung flush with the timeout race", async () => {
    vi.useFakeTimers();
    try {
      flushMock.mockReturnValue(new Promise(() => {}));
      captureServerEvent("payment_charge_executed");
      const scheduled = afterMock.mock.calls[0][0] as Promise<void>;
      let settled = false;
      void scheduled.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(2100);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("falls back to caught fire-and-forget when after() is unavailable", async () => {
    afterMock.mockImplementation(() => {
      throw new Error("after() outside request scope");
    });
    expect(() =>
      captureServerEvent("payment_refunded"),
    ).not.toThrow();
    await vi.waitFor(() => expect(captureMock).toHaveBeenCalledTimes(1));
  });
});
