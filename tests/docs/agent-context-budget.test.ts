import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { agentContext, claudeImports } from "../../scripts/agent-context.mjs";

// Every byte an agent session starts with is paid on every turn of every session. The root instructions hold only what
// tests, lints and scripts cannot catch; a new rule becomes a check, not a paragraph. Raising this budget needs the
// evidence that the extra text changes outcomes (docs/reviews/agent-instructions-ablation-2026-12/RESULTS.md).
const AUTO_LOADED_BUDGET_BYTES = 9000;

describe("agent context budget", () => {
  it("every @ import in CLAUDE.md resolves", () => {
    expect(() => claudeImports(process.cwd())).not.toThrow();
  });

  it(`auto-loaded agent instructions stay within ${AUTO_LOADED_BUDGET_BYTES} bytes`, () => {
    const ctx = agentContext(process.cwd()) as { rows: { file: string; kind: string; bytes: number }[]; autoBytes: number };
    const auto = ctx.rows.filter((r) => r.kind === "auto").map((r) => `${r.file} ${r.bytes}`);
    expect(auto.length).toBeGreaterThan(0);
    expect(ctx.autoBytes, `auto-loaded: ${auto.join(", ")}`).toBeLessThanOrEqual(AUTO_LOADED_BUDGET_BYTES);
  });
});
