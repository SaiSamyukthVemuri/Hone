import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSetupGuide, type SetupGuide, type SetupGuideFacts } from "@/lib/onboarding/setup-guide";

const STUDIO = "11111111-2222-4333-8444-555555555555";
const h = vi.hoisted(() => ({ role: "owner", guide: null as unknown, load: vi.fn(), capture: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: h.role }, studio: { id: STUDIO, name: "Example Studio" } }),
}));
vi.mock("@/lib/onboarding/setup-guide-read", () => ({ loadSetupGuide: h.load }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: h.capture }));

const { continueSetupAction, finishSetupAction } = await import("@/app/(app)/getting-started/actions");

const facts = (over: Partial<SetupGuideFacts> = {}): SetupGuideFacts => ({
  readiness: { status: "ready" }, activeServices: 1, hasOpenDay: null,
  studio: { send_confirmation_emails: true, postcare_aftercare_text: "a", cancellation_policy_text: "b", no_show_policy_text: "c" },
  payments: "ready", paymentsSkipped: false, card: "not_required", appointments: 1, bookingPageHref: "/book/example", ...over,
});
const form = (fields: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const withGuide = (guide: SetupGuide) => h.load.mockResolvedValue(guide);
const noEmails = () => buildSetupGuide(facts({ studio: { ...facts().studio, send_confirmation_emails: false } }));

beforeEach(() => {
  h.role = "owner";
  h.load.mockReset();
  h.capture.mockReset();
});

describe("continueSetupAction", () => {
  it.each([["continue", () => continueSetupAction(null, form())], ["finish", () => finishSetupAction()]])("%s: a practitioner is refused before anything is read or measured", async (_name, run) => {
    h.role = "practitioner";
    expect(await run()).toEqual({ message: "Only the studio owner can set up the studio." });
    expect(h.load).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("opens the first unfinished step and measures only the studio, a fixed word and a count", async () => {
    withGuide(noEmails());
    await expect(continueSetupAction(null, form())).rejects.toThrow("REDIRECT /settings/studio/email?setup=messages");
    expect(h.capture.mock.calls).toEqual([[{
      actor: { kind: "studio", id: STUDIO },
      event: "setup_step_opened",
      properties: { studio_id: STUDIO, setup_step: "messages", setup_steps_done: 6 },
    }]]);
  });

  it("stays on the page with a reason when its step is not finished", async () => {
    withGuide(noEmails());
    const res = await continueSetupAction(null, form({ from: "messages", path: "/settings/studio/email" }));
    expect(res?.message).toMatch(/^Not finished yet\. Turn on the confirmation email/);
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("never sends the owner to an address from the form", async () => {
    withGuide(noEmails());
    await expect(continueSetupAction(null, form({ from: "messages", path: "https://evil.example" }))).rejects.toThrow("REDIRECT /settings/studio/email?setup=messages");
    await expect(continueSetupAction(null, form({ from: "nonsense", path: "//evil.example" }))).rejects.toThrow("REDIRECT /settings/studio/email?setup=messages");
  });

  it("returns to the overview for the test booking, which opens in its own tab, and when nothing is left", async () => {
    withGuide(buildSetupGuide(facts({ appointments: 0 })));
    await expect(continueSetupAction(null, form())).rejects.toThrow(/^REDIRECT \/getting-started$/);
    expect(h.capture).not.toHaveBeenCalled();
    withGuide(buildSetupGuide(facts()));
    await expect(continueSetupAction(null, form())).rejects.toThrow(/^REDIRECT \/getting-started$/);
  });
});

describe("finishSetupAction", () => {
  it("refuses while a step is unfinished, and measures nothing", async () => {
    withGuide(noEmails());
    expect((await finishSetupAction())?.message).toMatch(/not finished yet/);
    expect(h.capture).not.toHaveBeenCalled();
  });
  it("records completion once the server agrees, then opens the dashboard", async () => {
    withGuide(buildSetupGuide(facts()));
    await expect(finishSetupAction()).rejects.toThrow("REDIRECT /dashboard");
    expect(h.capture.mock.calls[0][0]).toEqual({ actor: { kind: "studio", id: STUDIO }, event: "setup_guide_completed", properties: { studio_id: STUDIO, setup_steps_done: 7 } });
  });
});
