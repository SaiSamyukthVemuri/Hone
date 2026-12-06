import { beforeAll, describe, expect, it } from "vitest";
import {
  nextSetupStep,
  type ChecklistItem,
  type GettingStarted,
} from "@/lib/onboarding/getting-started";

const item = (
  key: string,
  status: ChecklistItem["status"],
  href: string | null = `/settings/${key}`,
): ChecklistItem => ({ key, label: `Do ${key}`, explanation: "why", status, href });

const checklist = (...sections: Array<[string, ChecklistItem[]]>): GettingStarted => ({
  sections: sections.map(([key, items]) => ({ key, title: key, items })),
  autoDone: 0,
  autoTotal: 0,
});

describe("nextSetupStep", () => {
  it("returns the first actionable todo, in the builder's own order", () => {
    const c = checklist(
      ["basics", [item("a", "done"), item("b", "todo")]],
      ["booking", [item("c", "todo")]],
    );
    expect(nextSetupStep(c)?.key).toBe("b");
  });

  it("crosses a section boundary rather than stopping at the first section", () => {
    const c = checklist(
      ["basics", [item("a", "done"), item("b", "done")]],
      ["booking", [item("c", "todo")]],
    );
    expect(nextSetupStep(c)?.key).toBe("c");
  });

  it("never points at a `review` item", () => {
    const c = checklist(["basics", [item("guide", "review"), item("real", "todo")]]);
    expect(nextSetupStep(c)?.key).toBe("real");
  });

  it("skips a todo with no href and CONTINUES, rather than blocking", () => {
    const c = checklist(["basics", [item("unnavigable", "todo", null), item("next", "todo")]]);
    expect(nextSetupStep(c)?.key).toBe("next");
  });

  it("returns null when every item is done, so a set-up studio sees no CTA", () => {
    const c = checklist(["basics", [item("a", "done")]], ["booking", [item("b", "done")]]);
    expect(nextSetupStep(c)).toBeNull();
  });

  it("returns null when the only outstanding items are review or unnavigable", () => {
    const c = checklist(["basics", [item("g", "review"), item("u", "todo", null)]]);
    expect(nextSetupStep(c)).toBeNull();
  });

  it("returns the item itself, so the caller renders label/explanation without re-deriving", () => {
    const c = checklist(["basics", [item("services", "todo", "/settings/services")]]);
    const next = nextSetupStep(c);
    expect(next).toMatchObject({
      key: "services",
      label: "Do services",
      explanation: "why",
      href: "/settings/services",
    });
  });

  it("is pure — calling it twice does not mutate the checklist", () => {
    const c = checklist(["basics", [item("a", "todo")]]);
    const before = JSON.stringify(c);
    nextSetupStep(c);
    nextSetupStep(c);
    expect(JSON.stringify(c)).toBe(before);
  });
});

describe("legacyChecklistMayOfferNextStep", () => {
  let gate: (o: {
    isOwner: boolean;
    onboardingV2Enabled?: boolean | null;
    signalsAvailable: boolean;
  }) => boolean;
  beforeAll(async () => {
    ({ legacyChecklistMayOfferNextStep: gate } = await import(
      "@/lib/onboarding/getting-started"
    ));
  });

  it("1. owner + legacy + signals read -> CTA shown", () => {
    expect(
      gate({ isOwner: true, onboardingV2Enabled: false, signalsAvailable: true }),
    ).toBe(true);
  });

  it("2. owner + v2 -> hidden, because v2 owns that sequence", () => {
    expect(
      gate({ isOwner: true, onboardingV2Enabled: true, signalsAvailable: true }),
    ).toBe(false);
  });

  it("3. non-owner + legacy -> hidden, though the checklist still renders", () => {
    expect(
      gate({ isOwner: false, onboardingV2Enabled: false, signalsAvailable: true }),
    ).toBe(false);
  });

  it("4. non-owner + v2 -> hidden", () => {
    expect(
      gate({ isOwner: false, onboardingV2Enabled: true, signalsAvailable: true }),
    ).toBe(false);
  });

  it("5. owner + MISSING optional column -> legacy CTA shown (skew-tolerant)", () => {
    expect(gate({ isOwner: true, signalsAvailable: true })).toBe(true);
    expect(
      gate({ isOwner: true, onboardingV2Enabled: null, signalsAvailable: true }),
    ).toBe(true);
  });

  it("FAILS CLOSED: an unreadable signal hides the CTA even for an eligible owner", () => {
    expect(
      gate({ isOwner: true, onboardingV2Enabled: false, signalsAvailable: false }),
    ).toBe(false);
    expect(gate({ isOwner: true, signalsAvailable: false })).toBe(false);
  });

  it("unavailable signals are never rescued by the other gates passing", () => {
    for (const v2 of [true, false, null, undefined]) {
      for (const owner of [true, false]) {
        expect(
          gate({ isOwner: owner, onboardingV2Enabled: v2, signalsAvailable: false }),
        ).toBe(false);
      }
    }
  });
});

describe("nextStepSignalsAvailable covers every collapsing read", () => {
  const guardExpression = async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("lib/onboarding/getting-started.ts", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    return code.slice(
      code.indexOf("const nextStepSignalsAvailable ="),
      code.indexOf("const notes = (noteRows"),
    );
  };

  it("every read whose failure or truncation collapses the signal is consulted", async () => {
    const expr = await guardExpression();
    for (const read of [
      "appointments.error",
      "clients.error",
      "sterile.error",
      "disinfectants.error",
      "payments.error",
      "blocksRes.error",
      "notesRes.error",
      "blocksTruncated",
      "notesTruncated",
      "reactionRowsClipped",
      "treatmentConsent.ok",
    ]) {
      expect(expr, `${read} must gate next-step selection`).toContain(read);
    }
  });

  it("a COMMENTED-OUT guard term fails the proof — line and block form alike", async () => {
    const strip = (src: string) =>
      src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(strip("  // !clients.error &&\n  !payments.error")).not.toContain(
      "clients.error",
    );
    expect(strip("  /* !clients.error && */\n  !payments.error")).not.toContain(
      "clients.error",
    );
    expect(strip("  // note\n  !clients.error &&")).toContain("clients.error");
  });

  it("the bounded reads probe at cap + 1 so truncation is detectable", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("lib/onboarding/getting-started.ts", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).toContain("BLOCK_SIGNAL_CAP + 1");
    expect(code).toContain("NOTE_SIGNAL_CAP + 1");
    expect(code).toMatch(/blocksTruncated\s*=\s*\(blockRows\?\.length \?\? 0\) > BLOCK_SIGNAL_CAP/);
    expect(code).toMatch(/notesTruncated\s*=\s*\(noteRows\?\.length \?\? 0\) > NOTE_SIGNAL_CAP/);
  });

  it("the EMBEDDED rowset is clip-checked at >=, because it cannot be probed", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("lib/onboarding/getting-started.ts", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).toMatch(
      /reactionRowsClipped\s*=\s*blocks\.some\(\s*\(b\)\s*=>\s*\(b\.electrolysis_entries\?\.length \?\? 0\) >= EMBEDDED_ROW_CEILING/,
    );
    expect(code).toMatch(/EMBEDDED_ROW_CEILING = 1_?000/);
  });

  it("the embedded ceiling matches the Data API's configured max_rows", async () => {
    const { readFileSync } = await import("node:fs");
    const cfg = readFileSync("supabase/config.toml", "utf8");
    const configured = Number(/^max_rows\s*=\s*(\d+)/m.exec(cfg)?.[1]);
    const code = readFileSync("lib/onboarding/getting-started.ts", "utf8");
    const pinned = Number(
      /EMBEDDED_ROW_CEILING = ([\d_]+)/.exec(code)?.[1]?.replace(/_/g, ""),
    );
    expect(configured).toBeGreaterThan(0);
    expect(pinned).toBe(configured);
  });

  it("a clipped embed makes the reaction predicate unknown, never 'not done'", () => {
    const CEILING = 1_000;
    const clipped = [{ electrolysis_entries: new Array(CEILING).fill({}) }];
    const complete = [{ electrolysis_entries: new Array(CEILING - 1).fill({}) }];
    const isClipped = (rows: Array<{ electrolysis_entries?: unknown[] }>) =>
      rows.some((b) => (b.electrolysis_entries?.length ?? 0) >= CEILING);
    expect(isClipped(clipped)).toBe(true);
    expect(isClipped(complete)).toBe(false);
    expect(isClipped([{}])).toBe(false);
  });

  it("the block and note responses keep their error — destructuring must not discard it", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("lib/onboarding/getting-started.ts", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/\{\s*data:\s*blockRows\s*\}/);
    expect(code).not.toMatch(/\{\s*data:\s*noteRows\s*\}/);
    expect(code).toContain("blocksRes.error");
    expect(code).toContain("notesRes.error");
  });

  it("getActiveServices is deliberately absent — it throws rather than collapsing", async () => {
    const { readFileSync } = await import("node:fs");
    const q = readFileSync("lib/booking/queries.ts", "utf8");
    expect(q).toMatch(/getActiveServices[\s\S]{0,400}if \(error\) throw/);
  });
});
