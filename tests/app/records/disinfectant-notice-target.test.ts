import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const page = readFileSync("app/(app)/records/page.tsx", "utf8");
describe("records page: the disinfectant notice's target record", () => {
  it("accepts a `record` search parameter", () => {
    expect(page).toMatch(/searchParams: Promise<\{[^}]*record\?: string/);
  });
  it("passes the requested record to the disinfectants section", () => {
    expect(page).toMatch(/DisinfectantsSection\(\{[^}]*focusRecordId/);
  });
  it("opens the focused row's existing Edit form (details open)", () => {
    expect(page).toMatch(/<details open=\{editOpen\}/);
    expect(page).toMatch(/editOpen=\{r\.id === focusId\}/);
  });
  it("never echoes the requested id into the page", () => {
    expect(page).not.toMatch(/\{focusRecordId\}|\{sp\.record\}/);
  });
});
