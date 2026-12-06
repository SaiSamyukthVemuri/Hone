import { describe, expect, it } from "vitest";
import { isCurrentSection } from "@/app/(app)/PrimaryNavLink";
const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
describe("item 10: the app phone menu", () => {
  it("the shared rule: exact vs section, and a prefix sibling is not a section", () => {
    expect(isCurrentSection("/dashboard/capacity", "/dashboard", "exact")).toBe(false);
    expect(isCurrentSection("/dashboard/capacity", "/dashboard/capacity", "section")).toBe(true);
    expect(isCurrentSection("/clients/abc", "/clients", "section")).toBe(true);
    expect(isCurrentSection("/records-archive", "/records", "section")).toBe(false);
  });
});
