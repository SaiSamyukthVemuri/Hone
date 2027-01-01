import { expect, it } from "vitest";
import { prefillIntakeFromBooking } from "@/lib/intake/booking-prefill";

const client = { name: "Synthetic Client", email: "client@example.test", pendingEmail: null, phone: "416 555 0100" };

it("fills the intake with the booking details and stops asking for the same email and phone", () => {
  expect(prefillIntakeFromBooking({}, client, { firstBooking: false })).toEqual({
    responses: { legal_name: "Synthetic Client", email: "client@example.test", phone: "416 555 0100" },
    hiddenKeys: ["email", "phone"],
    askReferral: false,
  });
});

it("keeps every answer the client already saved", () => {
  const saved = { legal_name: "Legal Name", email: "other@example.test", referral_source: "A friend" };
  const result = prefillIntakeFromBooking(saved, client, { firstBooking: true });
  expect(result.responses).toMatchObject(saved);
  expect(result.responses.phone).toBe("416 555 0100");
  expect(result.hiddenKeys).toEqual(["email", "phone"]);
  expect(result.askReferral).toBe(false);
});

it("uses the typed address held back for a returning client, and asks only what it cannot fill", () => {
  const result = prefillIntakeFromBooking({}, { name: "", email: null, pendingEmail: "returning@example.test", phone: null }, { firstBooking: true });
  expect(result.responses).toEqual({ email: "returning@example.test" });
  expect(result.hiddenKeys).toEqual(["email", "referral_source"]);
  expect(result.askReferral).toBe(true);
});

it("leaves the referral question in the intake when the review does not ask it", () => {
  expect(prefillIntakeFromBooking({}, client, { firstBooking: false }).hiddenKeys).not.toContain("referral_source");
});
