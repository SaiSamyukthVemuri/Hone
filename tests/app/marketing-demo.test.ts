import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WALKTHROUGH } from "@/lib/marketing/content";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}
const PAGE = read("app/demo/page.tsx");
const FORM = read("app/_components/DemoForm.tsx");
const SURFACE = stripComments(PAGE + "\n" + FORM).replace(/\s+/g, " ");
describe("demo: request, not book", () => {
  it("resolves the CTA to a Request (lead-capture flow)", () => {
    expect(WALKTHROUGH.submitLabel.toLowerCase()).toContain("request");
    expect(WALKTHROUGH.submitLabel.toLowerCase()).not.toContain("book");
  });
  it("uses no 'Book … walkthrough' language anywhere on the demo surface", () => {
    expect(SURFACE).not.toMatch(/Book (a|the|your|my)[^.]*walkthrough/i);
    expect(SURFACE).not.toMatch(/Book a 15-minute/i);
  });
});
