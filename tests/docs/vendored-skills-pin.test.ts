import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The skills under .agents/skills/ are vendored from a third party, and HONE_PATCHES.md records exactly where Hone's copy
// deliberately differs: 8 files byte-identical to the captured upstream revision (Layer 1), 2 files carrying four reviewed
// fixes (Layer 2). Agents copy these snippets into product code, so a silent re-pull from upstream would reintroduce the four
// P2 defects without any test going red. This pins both layers to the record.

const ROOT = ".agents/skills";
const PATCHES = readFileSync(path.join(ROOT, "HONE_PATCHES.md"), "utf8");
const sha = (rel: string) => createHash("sha256").update(readFileSync(path.join(ROOT, rel))).digest("hex");

/** Layer 1 table rows: | `file` | `sha256` | */
const LAYER1 = new Map([...PATCHES.matchAll(/^\| `([\w-]+\/[\w-]+\.md)` \| `([0-9a-f]{64})` \|$/gm)].map((m) => [m[1], m[2]]));
const PATCHED = ["prototype/PICKER.md", "emil-design-eng/SKILL.md"];

function vendoredFiles(): string[] {
  return readdirSync(ROOT)
    .filter((d) => statSync(path.join(ROOT, d)).isDirectory())
    .flatMap((d) => readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(".md")).map((f) => `${d}/${f}`))
    .sort();
}

describe("vendored skills match HONE_PATCHES.md", () => {
  it("the record lists every vendored file, and only those", () => {
    expect([...LAYER1.keys()].sort()).toEqual(vendoredFiles());
  });

  it("every unpatched file is byte-identical to the recorded upstream revision", () => {
    for (const f of vendoredFiles().filter((f) => !PATCHED.includes(f))) expect(sha(f), f).toBe(LAYER1.get(f));
  });

  it("the two patched files differ from upstream and still carry all four fixes", () => {
    for (const f of PATCHED) expect(sha(f), f).not.toBe(LAYER1.get(f));
    const picker = readFileSync(path.join(ROOT, "prototype/PICKER.md"), "utf8");
    // Deviations 1 and 4: whole-string decimal validation, then a safe-integer range check with a variant-1 fallback.
    expect(picker).toContain("/^\\d+$/.test(raw)");
    expect(picker).toMatch(/Number\.isSafeInteger/);
    // Deviation 2: Shift is a modifier too.
    expect(picker).toMatch(/shiftKey/);
    // Deviation 3: the spring is driven by a MotionValue, not a plain number.
    expect(readFileSync(path.join(ROOT, "emil-design-eng/SKILL.md"), "utf8")).toMatch(/useMotionValue/);
  });

  it("deviation 4's decision: the accepted ?v shape is a complete decimal string, so 02 restores variant 2", () => {
    const accepted = (raw: string) => /^\d+$/.test(raw);
    expect(["2", "02"].every(accepted)).toBe(true);
    expect(["2abc", "2.5", "1e2", " 2", "-2", "0x2", ""].some(accepted)).toBe(false);
  });
});
