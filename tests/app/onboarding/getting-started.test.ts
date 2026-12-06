import { COMPOSED_DASHBOARD } from "../dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import {
  buildGettingStarted,
  type GettingStartedSignals,
} from "@/lib/onboarding/getting-started";
const DASH = COMPOSED_DASHBOARD;
function signals(over: Partial<GettingStartedSignals> = {}): GettingStartedSignals {
  return {
    studioName: "Willow Electrolysis",
    practitionerName: "Chloe Vemuri LE",
    hasSlug: true,
    activeServices: 3,
    appointments: 5,
    clients: 2,
    sessions: 4,
    treatmentAreas: 6,
    hasFrequency: true,
    hasProbe: true,
    hasProbeLot: true,
    hasReactionOrTolerance: true,
    hasNextVisitNote: true,
    liveTreatmentConsent: true,
    sterileItems: 1,
    disinfectants: 1,
    paymentAttempts: 2,
    runtimeLivemode: false,
    nextStepSignalsAvailable: true,
    ...over,
  };
}
describe("buildGettingStarted", () => {
  it("renders all six sections", () => {
    const out = buildGettingStarted(signals());
    expect(out.sections.map((s) => s.key)).toEqual([
      "basics",
      "booking",
      "charting",
      "records",
      "daily",
      "payments",
    ]);
  });
  it("auto-detected items flip done/todo from data; progress counts auto items only", () => {
    const all = buildGettingStarted(signals());
    expect(all.autoDone).toBe(all.autoTotal);
    const none = buildGettingStarted(
      signals({
        sterileItems: 0,
        disinfectants: 0,
        hasProbeLot: false,
        appointments: 0,
        paymentAttempts: 0,
      }),
    );
    expect(none.autoDone).toBe(all.autoTotal - 5);
    const reviewCount = none.sections
      .flatMap((s) => s.items)
      .filter((i) => i.status === "review").length;
    expect(reviewCount).toBeGreaterThan(0);
  });
  it("sterile/disinfectant/probe-lot signals mark their items done", () => {
    const out = buildGettingStarted(signals());
    const find = (k: string) =>
      out.sections.flatMap((s) => s.items).find((i) => i.key === k)!;
    expect(find("sterile-item").status).toBe("done");
    expect(find("disinfectant").status).toBe("done");
    expect(find("probe-lot").status).toBe("done");
    const empty = buildGettingStarted(
      signals({ sterileItems: 0, disinfectants: 0, hasProbeLot: false }),
    );
    const findE = (k: string) =>
      empty.sections.flatMap((s) => s.items).find((i) => i.key === k)!;
    expect(findE("sterile-item").status).toBe("todo");
    expect(findE("disinfectant").status).toBe("todo");
    expect(findE("probe-lot").status).toBe("todo");
  });
  it("payments items are state-driven by runtime mode (test runtime)", () => {
    const out = buildGettingStarted(signals());
    const items = out.sections.find((s) => s.key === "payments")!.items;
    expect(items.map((i) => i.key)).toEqual([
      "test-payments",
      "payment-mode",
      "legal-approved",
      "stripe-connect",
    ]);
    expect(items[1].label).toBe("Live payments are off in this environment");
    expect(items[1].status).toBe("review");
    expect(items[1].explanation).toMatch(/No real cards can be charged here/);
  });
  it("payments items are state-driven by runtime mode (live runtime)", () => {
    const out = buildGettingStarted(signals({ runtimeLivemode: true, paymentAttempts: 1 }));
    const items = out.sections.find((s) => s.key === "payments")!.items;
    expect(items.map((i) => i.key)).toEqual([
      "payments-used",
      "payment-mode",
      "legal-approved",
      "stripe-connect",
    ]);
    expect(items[0].label).toBe("Payments available (live)");
    expect(items[0].status).toBe("done");
    expect(items[1].label).toBe("Live payments enabled");
    expect(items[1].status).toBe("done");
    const all = items.map((i) => i.label + " " + i.explanation).join(" ");
    expect(all).not.toMatch(/Live payments are off(?! in this environment)/);
    expect(all).not.toMatch(/review pending|checklist pending/i);
  });
});
