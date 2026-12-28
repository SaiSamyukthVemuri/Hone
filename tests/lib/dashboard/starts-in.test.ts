import { describe, expect, it } from "vitest";

import { startsInText } from "@/lib/dashboard/starts-in";

describe("how soon the next visit is", () => {
  const at = (iso: string) => startsInText("2026-11-19T18:25:00Z", Date.parse(iso));
  it.each([
    ["2026-11-19T18:00:00Z", "In 25 min"],
    ["2026-11-19T18:24:30Z", "In 1 min"],
    ["2026-11-19T16:10:00Z", "In 2 h 15 min"],
    ["2026-11-19T18:25:00Z", "Started"],
    ["2026-11-19T18:40:00Z", "Started"],
  ])("at %s it says %s", (now, words) => expect(at(now)).toBe(words));
});
