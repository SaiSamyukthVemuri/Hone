import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canViewClientBilling } from "@/lib/clients/profile-tabs";

const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");

describe("the profile header's lifetime spend is owner-only", () => {
  it("isOwner is the billing permission, which only the owner holds", () => {
    expect(page).toMatch(/const isOwner = canViewClientBilling\(practitioner\.role\);/);
    expect(["owner", "practitioner", "receptionist", null].map(canViewClientBilling)).toEqual([true, false, false, false]);
  });
  it("the only render of the lifetime total sits inside the isOwner gate", () => {
    const renders = page.match(/formatPrice\(lifetimeCents\)/g) ?? [];
    expect(renders).toHaveLength(1);
    const at = page.indexOf("formatPrice(lifetimeCents)");
    const gate = page.lastIndexOf("{isOwner && sessionsWithPrice > 0 && (", at);
    expect(gate).toBeGreaterThan(-1);
    expect(page.slice(gate, at)).not.toMatch(/\)\}/);
  });
});
