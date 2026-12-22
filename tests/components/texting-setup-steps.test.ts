import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { setupSteps, type SetupFacts, type SetupStepState } from "@/app/(app)/settings/integrations/text-messaging/setup-steps";
import { SetupSteps } from "@/app/(app)/settings/integrations/text-messaging/SetupSteps";
import type { SenderApproval, SenderStatus } from "@/lib/sms/sender-status";
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");

const LOCAL = "+16045550102";
const TOLL_FREE = "+18445550123";
const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
  country: "CA", path: "own", sender: null, resumable: false, claimedNumber: null, approval: "unknown", simulatedRegistration: null,
  detailsConfirmed: false, mobileVerified: false, shared: "not_requested", texting: "off", openStep: null, ...over,
});
const states = (over: Partial<SetupFacts>) => Object.fromEntries(setupSteps(facts(over)).map((s) => [s.id, s.state]));
const own = (status: SenderStatus, approval: SenderApproval, over: Partial<SetupFacts> = {}) =>
  states({ sender: { status, phoneNumber: LOCAL }, approval, detailsConfirmed: true, ...over });

describe("a studio's own number", () => {
  it("Canada starts at the number, with the mobile step; the United States has no mobile step", () => {
    expect(states({})).toEqual({ number: "in_progress", details: "not_started", mobile: "not_started", registration: "not_started", enabled: "not_started" });
    expect(states({ country: "US" })).toEqual({ number: "in_progress", details: "not_started", registration: "not_started", enabled: "not_started" });
  });
  it("opening a step in the form marks it in progress and never completes it", () => {
    expect(states({ openStep: "details" }).details).toBe("in_progress");
    expect(states({ openStep: "mobile" }).mobile).toBe("in_progress");
    expect(states({ openStep: "number" }).number).toBe("in_progress");
  });
  it("an unfinished setup keeps its number and details, and asks for the mobile again", () => {
    const stopped = { resumable: true, detailsConfirmed: true } as const;
    expect(states({ ...stopped, sender: { status: "error", phoneNumber: LOCAL } })).toEqual({
      number: "completed", details: "completed", mobile: "action_required", registration: "not_started", enabled: "not_started",
    });
    expect(states({ ...stopped, sender: { status: "provisioning", phoneNumber: null }, claimedNumber: LOCAL }).number).toBe("completed");
    expect(states({ ...stopped, sender: { status: "error", phoneNumber: LOCAL }, mobileVerified: true }).mobile).toBe("completed");
  });
  it("a setup that cannot be retried sends the owner to support", () => {
    expect(own("error", "unknown").enabled).toBe("action_required");
  });
  it.each<[SenderApproval, SetupStepState, SetupStepState]>([
    ["not_filed", "action_required", "not_started"],
    ["pending", "completed", "pending_approval"],
    ["needs_changes", "action_required", "not_started"],
    ["rejected", "rejected", "not_started"],
    ["suspended", "action_required", "not_started"],
    ["unknown", "temporarily_unavailable", "not_started"],
    ["paused", "temporarily_unavailable", "action_required"],
    ["approved", "completed", "in_progress"],
  ])("toll-free with approval %s: registration %s, texting %s", (approval, registration, enabled) => {
    expect(states({ country: "US", sender: { status: "awaiting_verification", phoneNumber: TOLL_FREE }, approval, detailsConfirmed: true })).toEqual({
      number: "completed", details: "completed", registration, enabled,
    });
  });
  it("a local number's pending approval does not claim a registration was submitted", () => {
    expect(own("active", "pending")).toMatchObject({ mobile: "completed", registration: "in_progress", enabled: "pending_approval" });
  });
  it("the simulated registration drives the same step on synthetic Kappa", () => {
    expect(own("active", "pending", { simulatedRegistration: "Draft" })).toMatchObject({ registration: "action_required", enabled: "not_started" });
    expect(own("active", "pending", { simulatedRegistration: "Pending" })).toMatchObject({ registration: "completed", enabled: "pending_approval" });
    expect(own("active", "rejected", { simulatedRegistration: "Needs changes" })).toMatchObject({ registration: "rejected", enabled: "not_started" });
  });
  it("texting is active only when the server says texts go out", () => {
    expect(own("active", "approved", { texting: "on" }).enabled).toBe("active");
    expect(own("active", "approved", { texting: "off" }).enabled).toBe("in_progress");
    expect(own("active", "approved", { texting: "paused" }).enabled).toBe("action_required");
  });
  it("a released number counts as none, and an unreadable sender claims nothing", () => {
    expect(states({ sender: { status: "released", phoneNumber: LOCAL } }).number).toBe("in_progress");
    expect(new Set(Object.values(states({ sender: "unreadable", detailsConfirmed: true })))).toEqual(new Set(["temporarily_unavailable"]));
  });
  it("no confirmed country and no number: no steps yet", () => {
    expect(setupSteps(facts({ country: null }))).toEqual([]);
  });
});

describe("the shared number", () => {
  it.each<[SetupFacts["shared"], SetupFacts["texting"], SetupStepState, SetupStepState, SetupStepState]>([
    ["not_requested", "off", "in_progress", "not_started", "not_started"],
    ["awaiting_approval", "off", "completed", "pending_approval", "not_started"],
    ["declined", "off", "completed", "rejected", "not_started"],
    ["approved", "off", "completed", "completed", "in_progress"],
    ["approved", "on", "completed", "completed", "active"],
    ["approved", "paused", "completed", "completed", "action_required"],
    ["unreadable", "off", "temporarily_unavailable", "temporarily_unavailable", "not_started"],
  ])("%s with texting %s", (shared, texting, details, approval, enabled) => {
    expect(states({ path: "shared", shared, texting })).toEqual({ details, approval, enabled });
  });
});

describe("the step list", () => {
  const html = (over: Partial<SetupFacts>) => renderToStaticMarkup(createElement(SetupSteps, { steps: setupSteps(facts(over)) }) as ReactNode);
  it("draws a check only beside a completed or active step, always with its text state", () => {
    const out = html({ sender: { status: "active", phoneNumber: LOCAL }, approval: "approved", detailsConfirmed: true, texting: "on" });
    expect(out.match(/data-step-check/g)).toHaveLength(5);
    expect(out.match(/>Completed</g)).toHaveLength(4);
    expect(out).toContain(">Active<");
    expect(out).toContain("(604) 555-0102");
    expect(html({})).not.toContain("data-step-check");
  });
  it("marks one current step", () => {
    const out = html({});
    expect(out.match(/aria-current="step"/g)).toHaveLength(1);
    expect(out).toMatch(/data-step="number"[^>]*aria-current="step"/);
  });
});
