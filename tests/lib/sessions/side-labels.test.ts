import { describe, expect, it } from "vitest";
import {
  SESSION_BLOCK_SIDE_OPTIONS,
  sessionBlockSideLabel,
} from "@/lib/sessions/side-labels";
import { LATERALITY_LABELS, formatAreaLabel } from "@/lib/sessions/block-areas";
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
  it("bilateral renders as 'Bilateral', the same word a saved area uses", () => {
    const bilateral = SESSION_BLOCK_SIDE_OPTIONS.find(
      (o) => o.value === "bilateral",
    );
    expect(bilateral).toBeDefined();
    expect(bilateral?.label).toBe("Bilateral");
    expect(LATERALITY_LABELS.bilateral).toBe("Bilateral");
    expect(formatAreaLabel({ area: "Chin", laterality: "bilateral" })).toBe("Bilateral Chin");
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
  it("maps bilateral -> Bilateral", () => {
    expect(sessionBlockSideLabel("bilateral")).toBe("Bilateral");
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
  it("server validation in block-actions.ts still accepts bilateral", () => {
    const text = readFileSync(
      path.join(
        REPO_ROOT,
        "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      ),
      "utf8",
    );
    expect(text).toMatch(/"bilateral"/);
  });
  it("lib/types/database.ts SessionBlockSide union still includes bilateral", () => {
    const text = readFileSync(
      path.join(REPO_ROOT, "lib/types/database.ts"),
      "utf8",
    );
    expect(text).toMatch(/\|\s*"bilateral"/);
  });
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
describe("charting surfaces consume the shared side-labels helper", () => {
  it("block-setup-form imports SESSION_BLOCK_SIDE_OPTIONS from the shared helper", () => {
    const text = readFileSync(
      path.join(
        REPO_ROOT,
        "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
      ),
      "utf8",
    );
    expect(text).toMatch(
      /import \{ SESSION_BLOCK_SIDE_OPTIONS \} from "@\/lib\/sessions\/side-labels"/,
    );
    expect(text).not.toMatch(
      /\{\s*value:\s*"bilateral",\s*label:\s*"Bilateral"\s*\}/,
    );
  });
  it("the recorded area's title uses sessionBlockSideLabel for block.side, and the chart uses that title", () => {
    const view = readFileSync(
      path.join(
        REPO_ROOT,
        "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
      ),
      "utf8",
    );
    expect(view).toMatch(/blockAreaTitle\(block\)/);
    expect(view).not.toMatch(/block\.side\}/);
    const text = readFileSync(path.join(REPO_ROOT, "lib/sessions/area-title.ts"), "utf8");
    expect(text).toMatch(
      /import \{ sessionBlockSideLabel \} from "@\/lib\/sessions\/side-labels"/,
    );
    expect(text).toMatch(/sessionBlockSideLabel\(block\.side\)/);
    expect(text).not.toMatch(/extras\.push\(block\.side\)/);
  });
});
