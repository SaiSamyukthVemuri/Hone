import { describe, expect, it } from "vitest";
import { DASHBOARD_WITH_ROWS } from "./helpers/dashboard-source";
const PAGE = DASHBOARD_WITH_ROWS;
describe("dashboard card-on-file is owner-only", () => {
  it("the card read sits behind isOwner and a non-owner gets no load at all", () => {
    expect(PAGE).toMatch(
      /isOwner\s*\?\s*loadCardOnFileForStudio\(studio\.id, selectedDayClientIds\)\s*:\s*Promise\.resolve\(null\)/,
    );
    expect((PAGE.match(/loadCardOnFileForStudio\(/g) ?? []).length).toBe(1);
  });
  it("the pill renders for an owner only", () => {
    expect(PAGE).toContain("{isOwner && <CardOnFilePill status={cardOnFile} />}");
    expect((PAGE.match(/<CardOnFilePill/g) ?? []).length).toBe(1);
  });
});
