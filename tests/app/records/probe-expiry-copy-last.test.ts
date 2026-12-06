import { COMPOSED_DASHBOARD } from "../dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { exportSpec } from "@/lib/export/resource-registry";
const DASH = COMPOSED_DASHBOARD;
describe("dashboard 'Supplies expiring' card is studio-scoped", () => {
  it("dashboard fetches it scoped to the current studio + feeds the To-do model", () => {
    expect(DASH).toMatch(/getExpiringSterileItems\(studio\.id, todayLocal\)/);
    expect(DASH).toMatch(/supplies: expiringSupplies/);
    expect(DASH).toMatch(/buildNeedsAttention\(\{/);
    expect(DASH).toMatch(/<NeedsAttentionPanel\s+needs=\{v\.shown\}/);
    expect(DASH).not.toMatch(/SuppliesExpiringCard/);
  });
});
describe("PR #317: print expiry marker + export note", () => {
  it("the export README notes expiry is derivable from expiry_date (no CSV schema change)", () => {
    const spec = exportSpec("record_keeping_sterile_items");
    expect(spec.description).toMatch(
      /Expiry status is derivable from the expiry_date column/,
    );
    expect(spec.csvHeaders).toContain("expiry_date");
  });
});
