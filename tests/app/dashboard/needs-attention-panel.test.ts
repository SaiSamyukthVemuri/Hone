import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NEEDS_ATTENTION_COMPACT_COUNT } from "@/app/(app)/dashboard/needs-attention-panel";
const SRC = readFileSync(
  join(process.cwd(), "app/(app)/dashboard/needs-attention-panel.tsx"),
  "utf8",
);
describe("Needs Attention panel interaction contract", () => {
  it("the disclosure is a real button, not an anchor or hash link", () => {
    expect(SRC).toMatch(/<button\s+type="button"/);
    expect(SRC).not.toMatch(/href="#/);
    expect(SRC).not.toMatch(/href=\{`#/);
  });
  it("expanding never scrolls or moves focus programmatically", () => {
    expect(SRC).not.toMatch(/scrollIntoView|scrollTo\(|\.focus\(|window\.location|router\.(push|replace|back|prefetch)/);
  });
  it("opening an item is navigation only; the only writes are the owner's Dismiss and Restore of a reminder", () => {
    expect(SRC).not.toMatch(/use server|formAction|<form|fetch\(|\.rpc\(|\.from\(/);
    const actions = [...SRC.matchAll(/\b(\w+Action)\(/g)].map((m) => m[1]);
    expect([...new Set(actions)].sort()).toEqual(["dismissAttentionAction", "restoreAttentionAction"]);
  });
  it("starts compact", () => {
    expect(NEEDS_ATTENTION_COMPACT_COUNT).toBe(6);
  });
});
