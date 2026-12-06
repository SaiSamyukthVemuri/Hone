import { describe, expect, it } from "vitest";
import {
  SESSION_BLOCK_SIDE_OPTIONS,
  sessionBlockSideLabel,
} from "@/lib/sessions/side-labels";
describe("SESSION_BLOCK_SIDE_OPTIONS pins the five canonical values", () => {
  it("carries exactly five options in canonical order", () => {
    expect(SESSION_BLOCK_SIDE_OPTIONS.map((o) => o.value)).toEqual([
      "center",
      "left",
      "right",
      "bilateral",
      "n/a",
    ]);
  });
  it("bilateral renders as 'Both sides' (Chloe's ask)", () => {
    const bilateral = SESSION_BLOCK_SIDE_OPTIONS.find(
      (o) => o.value === "bilateral",
    );
    expect(bilateral).toBeDefined();
    expect(bilateral?.label).toBe("Both sides");
    for (const opt of SESSION_BLOCK_SIDE_OPTIONS) {
      expect(opt.label).not.toBe("Bilateral");
    }
  });
  it("the other four labels are unchanged", () => {
    const byValue = new Map(
      SESSION_BLOCK_SIDE_OPTIONS.map((o) => [o.value, o.label] as const),
    );
    expect(byValue.get("center")).toBe("Center");
    expect(byValue.get("left")).toBe("Left");
    expect(byValue.get("right")).toBe("Right");
    expect(byValue.get("n/a")).toBe("n/a");
  });
});
describe("sessionBlockSideLabel maps stored values to user-facing labels", () => {
  it("maps bilateral -> Both sides", () => {
    expect(sessionBlockSideLabel("bilateral")).toBe("Both sides");
  });
  it("returns the canonical Title-case label for the other values", () => {
    expect(sessionBlockSideLabel("center")).toBe("Center");
    expect(sessionBlockSideLabel("left")).toBe("Left");
    expect(sessionBlockSideLabel("right")).toBe("Right");
    expect(sessionBlockSideLabel("n/a")).toBe("n/a");
  });
  it("returns null for null / undefined", () => {
    expect(sessionBlockSideLabel(null)).toBeNull();
    expect(sessionBlockSideLabel(undefined)).toBeNull();
  });
});
import { readFileSync } from "node:fs";
import path from "node:path";
const REPO_ROOT = path.resolve(__dirname, "../../..");
describe("internal 'bilateral' value is unchanged", () => {
  it("migration 0039 CHECK constraint still pins bilateral", () => {
    const text = readFileSync(
      path.join(
        REPO_ROOT,
        "supabase/migrations/0039_session_block_structured_area.sql",
      ),
      "utf8",
    );
    expect(text).toMatch(/'bilateral'/);
  });
});
