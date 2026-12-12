import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { agentContext, claudeImports } from "../../scripts/agent-context.mjs";

// Every byte an agent session starts with is paid on every turn of every session. The root instructions hold only what
// tests, lints and scripts cannot catch; a new rule becomes a check, not a paragraph. Raising this budget needs the
// evidence that the extra text changes outcomes (docs/reviews/agent-instructions-ablation-2026-12/RESULTS.md).
// Measured 17,094 after the 2026-12 prune. About 10 KB of it is the pstack workflow (docs/engineering/pstack.md, the
// .cursor rule and AGENTS.md), kept by standing operator rule although it did not earn its bytes in that ablation.
// Raised to 20,000 on 2026-12-12 (measured 19,667; about 19,760 with #2227) for operator-ruled authority text only, not prose an ablation
// could test: the Linear rule (#2125), the canonical merge authority (#2226), three safety pointers and two migration rules
// that no repo-wide guard checks. Raised to 20,700 on 2026-12-12 (measured 20,618) for the short binding deploy-before-apply
// statement (#2206/#2215); its full procedure lives in docs/engineering/deploy-before-apply.md, which is not auto-loaded.
const AUTO_LOADED_BUDGET_BYTES = 20_700;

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
