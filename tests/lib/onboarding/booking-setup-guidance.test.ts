import { expect, it } from "vitest";
import { parseBookingSettingsView } from "@/lib/booking/settings-error-codes";
import { onboardingBookingReadiness } from "@/lib/onboarding/booking-readiness";
import { hasBothPolicies } from "@/lib/settings/launch-completion";

const wait = { key: "wait_admission", label: "Waitlist", href: "/waitlist" } as const;
const hours = { key: "availability", label: "Set hours", href: "/settings/availability" } as const;

it("directs the owner to the first actionable blocker after an admission choice", () => {
  const readiness = onboardingBookingReadiness({
    status: "not_ready", blockers: [wait, hours], nextStep: wait, unavailable: [],
  });
  expect(readiness).toEqual({ state: "blocked", next: { label: hours.label, href: hours.href } });
});

it("leaves setup unknown when only admission is known and services could not load", () => {
  const readiness = onboardingBookingReadiness({
    status: "not_ready", blockers: [wait], nextStep: wait, unavailable: ["services"],
  });
  expect(readiness).toEqual({ state: "unknown" });
});

it("keeps known missing hours actionable when the service check cannot finish", () => {
  const readiness = onboardingBookingReadiness({
    status: "not_ready", blockers: [hours], nextStep: hours, unavailable: ["services"],
  });
  expect(readiness).toMatchObject({ state: "blocked", next: { href: hours.href } });
});

it("requires nonblank text for both policies before launch", () => {
  const policies = { cancellation_policy_text: "24 hours", no_show_policy_text: "Full fee" };
  expect(hasBothPolicies(policies)).toBe(true);
  expect(hasBothPolicies({ ...policies, cancellation_policy_text: " " })).toBe(false);
  expect(hasBothPolicies({ ...policies, no_show_policy_text: "" })).toBe(false);
});

it("selects only recognized booking settings views", () => {
  expect(parseBookingSettingsView("window")).toBe("window");
  expect(parseBookingSettingsView("link")).toBe("link");
  expect(parseBookingSettingsView("unknown")).toBeNull();
});
