import { describe, expect, it } from "vitest";
import {
  buildSetupGuide,
  continueFrom,
  SETUP_STEP_KEYS,
  setupStepAfter,
  setupStepHref,
  type SetupGuideFacts,
  type SetupPayments,
  type SetupStepKey,
} from "@/lib/onboarding/setup-guide";
import { NEW_CLIENT_BLOCKER_KEYS, type NewClientBlockerKey, type NewClientReadiness, type ReadinessAuthority } from "@/lib/booking/new-client-readiness";

const notReady = (keys: NewClientBlockerKey[], unavailable: ReadinessAuthority[] = []): NewClientReadiness => {
  const blockers = keys.map((key) => ({ key, label: `label ${key}`, href: `/settings/${key}` }));
  return { status: "not_ready", blockers, nextStep: blockers[0] ?? null, unavailable };
};

const facts = (over: Partial<SetupGuideFacts> = {}): SetupGuideFacts => ({
  readiness: { status: "ready" },
  activeServices: 2,
  hasOpenDay: null,
  studio: { send_confirmation_emails: true, postcare_aftercare_text: "Keep it clean.", cancellation_policy_text: "24 hours.", no_show_policy_text: "Full fee." },
  payments: "ready",
  paymentsSkipped: false,
  card: "not_required",
  appointments: 1,
  bookingPageHref: "/book/example",
  ...over,
});
const step = (f: SetupGuideFacts, key: SetupStepKey) => buildSetupGuide(f).steps.find((s) => s.key === key)!;

describe("buildSetupGuide", () => {
  it("lists the seven steps in the owner's order", () => {
    expect(buildSetupGuide(facts()).steps.map((s) => s.key)).toEqual(["studio", "services", "hours", "policies", "payments", "messages", "test_booking"]);
  });

  it("a finished studio has no next step and is complete", () => {
    const guide = buildSetupGuide(facts());
    expect(guide).toMatchObject({ next: null, complete: true, doneCount: 7, totalCount: 7 });
  });

  it("walks a new studio through every step in order as each one is finished", () => {
    const bare = { send_confirmation_emails: false, postcare_aftercare_text: null, cancellation_policy_text: null, no_show_policy_text: null };
    let f = facts({ readiness: notReady(["studio_name", "consultation_service", "availability", "treatment_consent"]), activeServices: 0, studio: bare, payments: "not_connected", appointments: 0 });
    const seen: Array<string | undefined> = [];
    const visit = (over: Partial<SetupGuideFacts>) => {
      const next = buildSetupGuide(f).next;
      seen.push(next ? `${next.key} ${next.href}` : undefined);
      f = { ...f, ...over };
    };
    visit({ readiness: notReady(["consultation_service", "availability", "treatment_consent"]) });
    visit({ readiness: notReady(["availability", "treatment_consent"]), activeServices: 1 });
    visit({ readiness: notReady(["treatment_consent"]) });
    visit({ readiness: { status: "ready" } });
    visit({ studio: { ...bare, cancellation_policy_text: "a", no_show_policy_text: "b" } });
    visit({ payments: "ready" });
    visit({ studio: { ...f.studio, send_confirmation_emails: true } });
    visit({ studio: { ...f.studio, postcare_aftercare_text: "c" } });
    visit({ appointments: 1 });
    expect(seen).toEqual([
      "studio /settings/studio_name",
      "services /settings/services",
      "hours /settings/availability",
      "policies /settings/treatment_consent",
      "policies /settings/forms/cancellation-policy",
      "payments /settings/payments/setup",
      "messages /settings/studio/email",
      "messages /settings/forms/postcare",
      "test_booking /book/example",
    ]);
    expect(buildSetupGuide(f).complete).toBe(true);
  });

  it("every structural booking blocker is owned by a step that names it as to do", () => {
    const choices: NewClientBlockerKey[] = ["wait_admission", "admission_closed"];
    for (const key of NEW_CLIENT_BLOCKER_KEYS.filter((k) => !choices.includes(k))) {
      expect(buildSetupGuide(facts({ readiness: notReady([key]) })).next, key).not.toBeNull();
    }
    for (const key of choices) {
      expect(buildSetupGuide(facts({ readiness: notReady([key]), hasOpenDay: true })).complete, key).toBe(true);
    }
  });

  it("a studio closed to new clients still needs a service and hours", () => {
    const readiness = notReady(["admission_closed"]);
    expect(step(facts({ readiness, activeServices: 0 }), "services").status).toBe("todo");
    expect(step(facts({ readiness, hasOpenDay: false }), "hours").status).toBe("todo");
    expect(step(facts({ readiness, hasOpenDay: null }), "hours").status).toBe("unknown");
    expect(step(facts({ readiness, hasOpenDay: true }), "hours").status).toBe("done");
  });
});

describe("a read that failed is never shown as unfinished or finished", () => {
  it("shows every step it could not check, and offers none of them", () => {
    const guide = buildSetupGuide(facts({ readiness: null, activeServices: null, payments: "unknown", appointments: null }));
    const unknown = guide.steps.filter((s) => s.status === "unknown").map((s) => s.key);
    expect(unknown).toEqual(["studio", "services", "hours", "policies", "payments", "test_booking"]);
    expect(guide.next).toBeNull();
    expect(guide.complete).toBe(false);
  });

  it.each([
    ["services", "services"],
    ["availability", "hours"],
    ["treatment_consent", "policies"],
  ] as const)("an unread %s check leaves %s unknown", (authority, key) => {
    expect(step(facts({ readiness: { status: "unknown", unavailable: [authority] } }), key).status).toBe("unknown");
  });

  it("the test booking waits while hours are unknown", () => {
    expect(step(facts({ readiness: { status: "unknown", unavailable: ["availability"] }, appointments: 0 }), "test_booking").status).toBe("waiting");
  });
});

describe("a step that cannot be finished today is never the next step", () => {
  const blocked: SetupPayments[] = ["unavailable", "charges_disabled", "in_review", "unknown"];
  it.each(blocked)("payments %s: goes on to the first test booking", (payments) => {
    const guide = buildSetupGuide(facts({ payments, appointments: 0 }));
    expect(guide.next?.key).toBe("test_booking");
  });

  it("payments left for later are not offered again, and do not block completion", () => {
    const guide = buildSetupGuide(facts({ payments: "not_connected", paymentsSkipped: true }));
    expect(guide).toMatchObject({ next: null, complete: true });
  });

  it("when booking needs a card, payments are required and the test booking waits for cards", () => {
    const f = facts({ card: "unavailable", payments: "not_connected", paymentsSkipped: true, appointments: 0 });
    const guide = buildSetupGuide(f);
    expect(guide.next).toMatchObject({ key: "payments", optional: false });
    expect(guide.complete).toBe(false);
    expect(step(f, "test_booking").status).toBe("waiting");
    expect(step({ ...f, payments: "ready", card: "ready" }, "test_booking").status).toBe("todo");
  });

  it.each([0, 3])("a required card with no live card authorization form is the owner's next step (%i appointments)", (appointments) => {
    const f = facts({ card: "form_needed", appointments });
    const guide = buildSetupGuide(f);
    expect(guide.next).toMatchObject({ key: "policies", href: "/settings/consent" });
    expect(guide.next!.detail).toMatch(/card authorization form/);
    expect(guide.complete).toBe(false);
    expect(continueFrom(guide, { key: "policies", path: "/settings/consent" }).kind).toBe("unfinished");
    expect(buildSetupGuide({ ...f, card: "ready" }).steps[3].status).toBe("done");
  });

  it("a failed card check is unknown, and cards the owner cannot fix are not available: neither is done", () => {
    expect(step(facts({ card: "unknown" }), "payments").status).toBe("unknown");
    expect(step(facts({ card: "unknown", appointments: 0 }), "test_booking").status).toBe("unknown");
    expect(step(facts({ card: "unavailable" }), "payments").status).toBe("unavailable");
    expect(step(facts({ card: "unavailable", appointments: 0 }), "test_booking").status).toBe("waiting");
    for (const card of ["unknown", "unavailable"] as const) expect(buildSetupGuide(facts({ card })).complete).toBe(false);
  });

  it("names the step that holds setup up when there is no next step", () => {
    expect(buildSetupGuide(facts({ card: "unavailable", payments: "charges_disabled", appointments: 0 }))).toMatchObject({ next: null, heldUpBy: { key: "payments", href: "/settings/payments/setup" } });
    expect(buildSetupGuide(facts({ card: "unavailable", payments: "not_connected" })).heldUpBy).toBeNull();
    expect(buildSetupGuide(facts()).heldUpBy).toBeNull();
  });

  it("offers the calendar when clients cannot use the booking page", () => {
    expect(step(facts({ appointments: 0, bookingPageHref: null }), "test_booking")).toMatchObject({ href: "/calendar", newTab: false });
    expect(step(facts({ appointments: 0, readiness: notReady(["wait_admission"]) }), "test_booking").href).toBe("/calendar");
  });

  it("property: a next step always has somewhere to go and is unfinished, for every mix of facts", () => {
    const payments: SetupPayments[] = ["ready", "not_connected", "onboarding_started", "charges_disabled", "charges_enabled_payouts_pending", "in_review", "unavailable", "unknown"];
    const readiness: Array<NewClientReadiness | null> = [null, { status: "ready" }, ...NEW_CLIENT_BLOCKER_KEYS.map((k) => notReady([k])), { status: "unknown", unavailable: ["services"] }];
    const cards: SetupGuideFacts["card"][] = ["not_required", "ready", "form_needed", "unavailable", "unknown"];
    let checked = 0;
    for (const p of payments) for (const r of readiness) for (const appointments of [null, 0, 3]) for (const card of cards) for (const email of [true, false]) {
      const f = facts({ payments: p, readiness: r, appointments, card, studio: { ...facts().studio, send_confirmation_emails: email } });
      const guide = buildSetupGuide(f);
      if (guide.next) {
        expect(guide.next.status).toBe("todo");
        expect(guide.next.href).toMatch(/^\//);
        expect(guide.complete && !guide.next.optional).toBe(false);
      }
      if (guide.complete) expect(["not_required", "ready"]).toContain(card);
      if (!guide.next && !guide.complete) expect(guide.heldUpBy !== null || guide.steps.some((s) => s.status === "unknown")).toBe(true);
      const test = guide.steps.at(-1)!;
      if (test.status === "todo") expect(guide.steps.slice(0, 3).every((s) => s.status === "done")).toBe(true);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(1000);
  });
});

describe("the first-run wizard keeps its own order while it is open", () => {
  it("offers the wizard's step when that step is unfinished", () => {
    const f = facts({ readiness: notReady(["consultation_service", "availability"]) });
    expect(buildSetupGuide(f).next?.key).toBe("services");
    expect(buildSetupGuide(f, "hours").next?.key).toBe("hours");
  });
  it("ignores a wizard step that is already done or cannot be done", () => {
    expect(buildSetupGuide(facts({ appointments: 0 }), "hours").next?.key).toBe("test_booking");
    expect(buildSetupGuide(facts({ appointments: 0, payments: "unavailable" }), "payments").next?.key).toBe("test_booking");
  });
});

describe("going on from a settings page", () => {
  const at = (key: SetupStepKey, path: string) => ({ key, path });
  it("opens the next unfinished step after the one just finished", () => {
    const guide = buildSetupGuide(facts({ readiness: notReady(["availability"]) }));
    expect(continueFrom(guide, at("services", "/settings/services"))).toMatchObject({ kind: "open", step: { key: "hours" } });
  });
  it("says so when the step on this page is still unfinished", () => {
    const guide = buildSetupGuide(facts({ readiness: notReady(["consultation_service"]), activeServices: 0 }));
    expect(continueFrom(guide, at("services", "/settings/services"))).toMatchObject({ kind: "unfinished", step: { key: "services" } });
  });
  it("opens the second page of a step that has two", () => {
    const guide = buildSetupGuide(facts({ studio: { ...facts().studio, no_show_policy_text: " " } }));
    expect(continueFrom(guide, at("policies", "/settings/consent"))).toMatchObject({ kind: "open", step: { key: "policies", href: "/settings/forms/cancellation-policy" } });
  });
  it("payments can be left for later, and do not come back after the following step", () => {
    const guide = buildSetupGuide(facts({ payments: "not_connected", appointments: 0 }));
    expect(guide.next?.key).toBe("payments");
    expect(setupStepAfter(guide, "payments")?.key).toBe("test_booking");
    expect(continueFrom(guide, at("payments", "/settings/payments/setup"))).toMatchObject({ kind: "open", step: { key: "test_booking" } });
    expect(continueFrom(guide, at("messages", "/settings/studio/email"))).toMatchObject({ kind: "open", step: { key: "test_booking" } });
    expect(continueFrom(buildSetupGuide(facts({ payments: "not_connected" })), at("messages", "/settings/studio/email"))).toEqual({ kind: "overview" });
  });
});

describe("setupStepHref", () => {
  it("marks settings pages only, with a fixed word", () => {
    const f = facts({ readiness: notReady(["availability"]), appointments: 0 });
    expect(setupStepHref(step(f, "hours"))).toBe("/settings/availability?setup=hours");
    expect(setupStepHref(step(facts({ appointments: 0 }), "test_booking"))).toBe("/book/example");
    expect(SETUP_STEP_KEYS).toHaveLength(7);
  });
});
