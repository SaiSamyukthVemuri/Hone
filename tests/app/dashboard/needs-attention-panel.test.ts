import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NEEDS_ATTENTION_COMPACT_COUNT } from "@/app/(app)/dashboard/needs-attention-panel";

// HON-65 shared UI lesson, applied to the Needs Attention panel: no anchor
// jumps, state and focus preserved, nothing that writes. These are source
// guards; the real click journey (expand with the keyboard, focus stays on the
// toggle, phone width) is a browser proof owned by Photos and is not claimed here.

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

  it("expanding never scrolls or moves focus programmatically; collapsing keeps the pressed button in view", () => {
    expect(SRC).not.toMatch(/scrollTo\(|\.focus\(|window\.location|router\.(push|replace|back|prefetch)/);
    // The button stands under a long list on a phone. Without this, "Show less" would leave the reader far below the list.
    expect(SRC.match(/scrollIntoView/g)).toHaveLength(1);
    expect(SRC).toMatch(/if \(expanded\) requestAnimationFrame\(\(\) => toggle\.scrollIntoView\(\{ block: "center" \}\)\);/);
  });
  it("one press shows the rest at every size, and what could not be checked stands outside it", () => {
    expect(SRC).not.toMatch(/lg:hidden/);
    expect(SRC.match(/data-testid="needs-attention-toggle"/g)).toHaveLength(1);
    const body = SRC.slice(SRC.lastIndexOf("  return (\n"));
    const always = body.slice(0, body.indexOf('data-testid="needs-attention-toggle"'));
    for (const note of ["{unavailableNote}", "{errorNote}", "{dismissalsNote}", "<StudioCard"]) expect(always, note).toContain(note);
    expect(body.slice(body.indexOf("{expanded && hasNotes && ("))).toMatch(/\{windowNote\}\s*\{unpaidNote\}\s*\{dismissedView\}/);
  });

  it("opening an item is navigation only; the only writes are the owner's Dismiss and Restore of a reminder", () => {
    expect(SRC).not.toMatch(/use server|formAction|<form|fetch\(|\.rpc\(|\.from\(/);
    const actions = [...SRC.matchAll(/\b(\w+Action)\(/g)].map((m) => m[1]);
    expect([...new Set(actions)].sort()).toEqual(["dismissAttentionAction", "restoreAttentionAction"]);
  });

  it("starts compact", () => {
    expect(NEEDS_ATTENTION_COMPACT_COUNT).toBe(4);
  });
});
