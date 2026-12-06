import { describe, expect, it } from "vitest";
import { isE2eFakeGoogleEnabled } from "@/lib/google-calendar/e2e/fake-google-guard";
describe("fake Google — not exposed in a production build", () => {
  it("is OFF by default in this (non-E2E) runtime", () => {
    expect(isE2eFakeGoogleEnabled(process.env)).toBe(false);
  });
});
