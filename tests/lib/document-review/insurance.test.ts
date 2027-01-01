import { describe, expect, it } from "vitest";
import { readInsurance } from "@/lib/document-review/insurance";

function values(text: string) {
  return Object.fromEntries(readInsurance(text).fields.map(field => [field.key, field.value]));
}

describe("insurance document review", () => {
  it("shows the source of each candidate including count and unit", () => {
    const lines = [
      "Member ID: SYN123", "Authorization number: AUTH-871", "Starts: 2026-04-01",
      "Ends: 2026-12-31", "Approved visits: 12",
    ];
    const doc = readInsurance(lines.join("\n"));
    expect(doc.fields.map(f => f.source)).toEqual([...lines, lines[4]]);
    expect(values(lines.join("\n"))).toEqual({
      member_id: "SYN123", number: "AUTH-871", starts_on: "2026-04-01", ends_on: "2026-12-31",
      approved: "12", unit: "visits",
    });
    expect(doc.warnings.join()).toMatch(/cannot confirm coverage/);
  });

  it("separates policy, group, coverage limits and dates from authorization", () => {
    const doc = values("Insurance card\nPayer: Cedar Insurance\nPolicy #: 0001" +
      "\nGroup number: 005\nCoverage starts: 2026-01-01\nCoverage ends: 2026-12-31\nCoverage limit: 60 minutes");
    expect(doc).toEqual({
      document_kind: "Insurance card", payer_name: "Cedar Insurance", policy_number: "0001", group_number: "005",
      coverage_starts_on: "2026-01-01", coverage_ends_on: "2026-12-31", limits: "60 minutes",
    });
  });

  it("discards conflicting dates without substituting the policy period", () => {
    const doc = values("Coverage starts: 2026-01-01\nAuthorization starts: 2026-12-31\nAuthorization ends: 2026-01-03");
    expect(doc).toEqual({ coverage_starts_on: "2026-01-01" });
  });

  it("leaves generic dates unassigned without authorization context", () => {
    expect(values("Insurance card\nValid from: 2026-01-01")).toEqual({ document_kind: "Insurance card" });
    expect(values("Approval starts: 2026-01-01")).toEqual({ starts_on: "2026-01-01" });
    expect(values("Valid from: 2026-01-01\nApproval number: A452")).toEqual({ starts_on: "2026-01-01", number: "A452" });
  });

  it("recognizes headings, never authorizes based on correspondence", () => {
    const doc = values("Subject: Notice of denial\nClaim ID: 00491\nApproved: 45 minutes\nWas this approved?");
    expect(doc).toEqual({ document_kind: "Denial notice", claim_number: "00491" });
    expect(values("This may be a denial notice.")).toEqual({});
    expect(values("Approved visits: 12\nStatus: Revoked")).toEqual({});
    expect(values("Subject: Claim rejection\nClaim # C172")).toEqual({ document_kind: "Claim rejection", claim_number: "C172" });
    expect(values("Authorization request\nApproved visits: 4")).toEqual({ document_kind: "Authorization request" });
  });

  it("extracts counts in supported units without converting", () => {
    expect(values("Member # 01234")).toEqual({ member_id: "01234" });
    expect(values("Approved: 120 minutes")).toEqual({ approved: "120", unit: "minutes" });
    expect(values("Authorized units: 1")).toEqual({ approved: "1", unit: "units" });
  });

  it.each([
    "Member ID: X01\nMember number: X02\nPolicy ID: P01",
    "Member: Test One\nPolicy ID: P01\nMember: Test Two\nMember ID: X02",
    "Insurance card\nApproval letter\nPolicy ID: P01",
    "Member ID: X01\fClaim ID: C02",
    "Approved visits: 6\nApproved: 40 minutes",
    "Authorization number: AUTH-001\nAuth ID: P02",
    "Member ID: X01 Policy ID: P01",
    "Member ID: X01\n" + "x".repeat(24_001),
  ])("does not combine documents (%#)", text => {
    expect(readInsurance(text).fields).toEqual([]);
    expect(readInsurance(text).warnings.length).toBeGreaterThan(0);
  });

  it.each([
    "", "Approved visits: 0", "Approved units: 100001", "Approved: 20", "Approved: 1.5 hours",
    "Visits: 70", "Requested visits: 2", "Not approved visits: 4", "Visit limit: -5 visits",
    "Member ID: unknown", "Member ID: ABC/01", "Group ID: 00�4", "Approval ID: 72 90", "Auth: denied",
    "Starts: 2026-02-29", "Ends: 12/11/2026", "Valid through: 31/12/28", "Valid from: tomorrow",
  ])("does not infer or repair missing information (%#)", text => {
    expect(readInsurance(text).fields).toEqual([]);
    expect(readInsurance(text).warnings.length).toBeGreaterThan(0);
  });
});
