import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("app/(app)/financials/statements/month-picker-input.tsx", "utf8");

describe("the statements month picker", () => {
  it("is keyed by the month it shows", () => expect(src).toMatch(/<input[^>]*\bkey=\{defaultValue\}/s));
  it("turns browser form restoration off", () => expect(src).toMatch(/<input[^>]*\bautoComplete="off"/s));
});
