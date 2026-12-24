import { describe, expect, it } from "vitest";
import { lengthUnlessNamed } from "@/lib/dashboard/visit-length";

describe("how long a visit takes is said once", () => {
  it("not again when the service already says it", () => {
    for (const name of ["Electrolysis 60 min", "Electrolysis (60 minutes)", "60-minute electrolysis", "Electrolysis 60min", "Electrolysis 1 hour", "Electrolysis 1h", "Electrolysis 1 hr"]) {
      expect(lengthUnlessNamed(name, 60), name).toBeNull();
    }
    expect(lengthUnlessNamed("Laser 1.5 hours", 90)).toBeNull();
    expect(lengthUnlessNamed("Laser 1 hr 15 min", 75)).toBeNull();
  });
  it("still when the name says nothing, or something else than the booked time", () => {
    for (const name of [null, undefined, "", "Electrolysis", "Area 60", "Minor touch-up", "Course of 60 hairs", "Electrolysis 45 min", "Electrolysis 1 hour", "Electrolysis 1.30 min"]) {
      expect(lengthUnlessNamed(name, 30), String(name)).toBe("30 min");
    }
    expect(lengthUnlessNamed("Electrolysis 30-45 min", 45), "a range does not say which").toBe("45 min");
    expect(lengthUnlessNamed("Electrolysis 30 to 45 min", 45)).toBe("45 min");
  });
});
