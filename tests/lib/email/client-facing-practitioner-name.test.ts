import { describe, expect, it } from "vitest";
import {
  CLIENT_FACING_PRACTITIONER_FALLBACK,
  clientFacingPractitionerName,
} from "@/lib/email/client-facing-practitioner-name";

// HON-48. The client-facing practitioner name: the display name, or exactly
// "Your practitioner" (product decision, 5 Dec 2026). Never an email address.

describe("clientFacingPractitionerName", () => {
  it("the fallback copy is exactly 'Your practitioner'", () => {
    expect(CLIENT_FACING_PRACTITIONER_FALLBACK).toBe("Your practitioner");
  });

  it("no practitioner at all is null, so each caller keeps its own copy", () => {
    expect(clientFacingPractitionerName(null)).toBeNull();
    expect(clientFacingPractitionerName(undefined)).toBeNull();
  });

  it("uses a set display name, trimmed", () => {
    expect(clientFacingPractitionerName({ display_name: "  Ana Ruiz ", email: "ana@example.test" })).toBe("Ana Ruiz");
  });

  it.each([
    ["blank", ""],
    ["whitespace", "  "],
    ["null", null],
    ["undefined", undefined],
    ["the practitioner's own email", "ana@example.test"],
    ["their email in another case", "ANA@Example.Test"],
    ["another email address", "someone@else.example"],
    ["a name wrapping the email", "Ana (ana@example.test)"],
  ])("display name %s gives the fallback, never the email", (_label, displayName) => {
    const out = clientFacingPractitionerName({ display_name: displayName, email: "ana@example.test" });
    expect(out).toBe("Your practitioner");
  });

  it("an @ that is not an email address is still a name", () => {
    expect(clientFacingPractitionerName({ display_name: "Ana @ Willow", email: "ana@example.test" })).toBe("Ana @ Willow");
  });

  it("works when only the display name was read", () => {
    expect(clientFacingPractitionerName({ display_name: "ana@example.test" })).toBe("Your practitioner");
    expect(clientFacingPractitionerName({ display_name: "Ana" })).toBe("Ana");
  });
});
