import { describe, expect, it } from "vitest";
import { EXPORT_RESOURCE_REGISTRY, pendingColumns, pendingResources } from "@/lib/export/resource-registry";
const TICKET_IDS = /\bHON-\d|\bTRUTH-/;
const REVIEW_MARKERS = new RegExp(`\\bCodex\\b|\\bInsurance\\b|\\bPrivacy [A-Z]|\\bOPS\\b|\\bPhotos R\\d|\\d{9,}`);
describe("the export registry's customer-visible text carries no review ids", () => {
  it("no reason or column note in the whole registry names a review thread, label or id (any run of nine digits)", () => {
    const strings: Array<[string, string]> = [];
    const walk = (path: string, v: unknown) => {
      if (typeof v === "string") strings.push([path, v]);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(`${path}[${i}]`, x));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(`${path}.${k}`, x);
    };
    walk("registry", EXPORT_RESOURCE_REGISTRY);
    expect(strings.length).toBeGreaterThan(500);
    expect(strings.filter(([, s]) => REVIEW_MARKERS.test(s)).map(([p]) => p)).toEqual([]);
  });
  it("the machine-write receipts entry that was reworded still says what the table is, in the text the page and the export README print", () => {
    const entry = pendingResources().find((r) => r.resource === "block_write_receipts");
    expect(entry, "block_write_receipts stays a pending resource").toBeTruthy();
    const reason = entry!.disposition.reason;
    expect(reason.startsWith("Introduced by migration 0301 so a machine-identity write")).toBe(true);
    expect(reason).toContain("a RECEIPT for a transport");
    expect(reason).toContain("Kept for the life of the block (no pruning).");
    expect(entry!.disposition.ticket).toBe("TRUTH-01B");
    expect(entry!.disposition.tier).toBe(2);
  });
  it("the pending column notes are covered by the same rule", () => {
    expect(pendingColumns().filter((c) => c.note && REVIEW_MARKERS.test(c.note))).toEqual([]);
  });
  it("no internal ticket id (HON-n, TRUTH-) is in any string either consumer renders: registry reasons and notes, the README line and the manifest row", () => {
    const rendered: Array<[string, string]> = [];
    const walk = (path: string, v: unknown, key = "") => {
      if (key === "ticket") return;
      if (typeof v === "string") rendered.push([path, v]);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(`${path}[${i}]`, x));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(`${path}.${k}`, x, k);
    };
    walk("registry", EXPORT_RESOURCE_REGISTRY);
    expect(rendered.filter(([, s]) => TICKET_IDS.test(s)).map(([p]) => p)).toEqual([]);
    for (const e of pendingResources()) expect(e.disposition.ticket).toMatch(/^TRUTH-01[A-Z]$/);
  });
});
