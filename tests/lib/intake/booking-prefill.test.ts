import { expect, it } from "vitest";
import { prefillIntakeFromBooking } from "@/lib/intake/booking-prefill";
import { INTAKE_STEPS, type Step } from "@/lib/intake/questions";

const client = { name: "Synthetic Client", email: "client@example.test", pendingEmail: null, phone: "416 555 0100" };

it("fills the intake with the booking details and stops asking for the same email and phone", () => {
  expect(prefillIntakeFromBooking({}, client, { firstBooking: false, steps: INTAKE_STEPS })).toEqual({
    responses: { legal_name: "Synthetic Client", email: "client@example.test", phone: "416 555 0100" },
    hiddenKeys: ["email", "phone"],
    askReferral: false,
    referral: { label: "How did you hear about us?", required: false },
  });
});

it("keeps every answer the client already saved", () => {
  const saved = { legal_name: "Legal Name", email: "other@example.test", referral_source: "A friend" };
  const result = prefillIntakeFromBooking(saved, client, { firstBooking: true, steps: INTAKE_STEPS });
  expect(result.responses).toMatchObject(saved);
  expect(result.responses.phone).toBe("416 555 0100");
  expect(result.hiddenKeys).toEqual(["email", "phone"]);
  expect(result.askReferral).toBe(false);
});

it("uses the typed address held back for a returning client, and asks only what it cannot fill", () => {
  const result = prefillIntakeFromBooking({}, { name: "", email: null, pendingEmail: "returning@example.test", phone: null }, { firstBooking: true, steps: INTAKE_STEPS });
  expect(result.responses).toEqual({ email: "returning@example.test" });
  expect(result.hiddenKeys).toEqual(["email", "referral_source"]);
  expect(result.askReferral).toBe(true);
});

it("leaves the referral question in the intake when the review does not ask it", () => {
  expect(prefillIntakeFromBooking({}, client, { firstBooking: false, steps: INTAKE_STEPS }).hiddenKeys).not.toContain("referral_source");
});

const withReferral = (change: Record<string, unknown> | null): ReadonlyArray<Step> => INTAKE_STEPS.map((step) => ({
  ...step,
  questions: change === null
    ? step.questions.filter((q) => q.key !== "referral_source")
    : step.questions.map((q) => (q.key === "referral_source" ? { ...q, ...change } : q)),
}));

it("asks the referral question as the studio issued it: its wording and whether it is required (HON-133)", () => {
  const steps = withReferral({ label: "Who sent you our way?", required: true });
  const result = prefillIntakeFromBooking({}, client, { firstBooking: true, steps });
  expect(result.askReferral).toBe(true);
  expect(result.referral).toEqual({ label: "Who sent you our way?", required: true });
  expect(result.hiddenKeys).toContain("referral_source");
  expect(prefillIntakeFromBooking({}, client, { firstBooking: true, steps: INTAKE_STEPS }).referral)
    .toEqual({ label: "How did you hear about us?", required: false });
});

it("does not ask the referral question when the studio hid it from the intake (HON-133)", () => {
  const result = prefillIntakeFromBooking({}, client, { firstBooking: true, steps: withReferral(null) });
  expect(result.askReferral).toBe(false);
  expect(result.referral).toBeNull();
  expect(result.hiddenKeys).not.toContain("referral_source");
});
