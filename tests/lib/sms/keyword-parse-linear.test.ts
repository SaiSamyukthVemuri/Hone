import { describe, expect, it } from "vitest";
import { isHelpKeyword, isOptOutKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";
describe("an inbound body's trailing punctuation is trimmed in linear time (CodeQL polynomial regex)", () => {
  it("a long run of '!' that does not end the body is answered quickly, and is no keyword", () => {
    const body = `${"!".repeat(40_000)}x`;
    const started = performance.now();
    for (const check of [isOptOutKeyword, isStopKeyword, isStartKeyword, isHelpKeyword]) expect(check(body)).toBe(false);
    expect(performance.now() - started).toBeLessThan(250);
  });
  it("trailing punctuation still trims: 'Stop!!', 'start.', 'HELP?' and 'stop ;' are keywords", () => {
    expect(isOptOutKeyword("Stop!!")).toBe(true);
    expect(isStartKeyword("start.")).toBe(true);
    expect(isHelpKeyword("HELP?")).toBe(true);
    expect(isOptOutKeyword("stop ;")).toBe(true);
    expect(isOptOutKeyword("st!op")).toBe(false);
  });
});
