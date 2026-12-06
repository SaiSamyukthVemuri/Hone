import { describe, expect, it } from "vitest";
import {
  PULSE_DELAY_DEFAULT,
  PULSE_DELAY_MIN,
  PULSE_DELAY_MAX,
  PULSE_DELAY_RANGE_ERROR,
} from "@/lib/constants";
describe("pulse delay: constants", () => {
  it("default 0.5, range 0.03–1.90, and the exact range error message", () => {
    expect(PULSE_DELAY_DEFAULT).toBe(0.5);
    expect(PULSE_DELAY_MIN).toBe(0.03);
    expect(PULSE_DELAY_MAX).toBe(1.9);
    expect(PULSE_DELAY_RANGE_ERROR).toBe(
      "Pulse delay must be between 0.03 and 1.90 seconds.",
    );
  });
});
