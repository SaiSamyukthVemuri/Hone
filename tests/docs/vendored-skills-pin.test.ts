import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = ".agents/skills";
const PATCHES = readFileSync(path.join(ROOT, "HONE_PATCHES.md"), "utf8");
const sha = (rel: string) => createHash("sha256").update(readFileSync(path.join(ROOT, rel))).digest("hex");

const LAYER1 = new Map([...PATCHES.matchAll(/^\| `([\w-]+\/[\w-]+\.md)` \| `([0-9a-f]{64})` \|$/gm)].map((m) => [m[1], m[2]]));
const PATCHED = ["prototype/PICKER.md", "emil-design-eng/SKILL.md"];
const LAYER2 = new Map(
  [...PATCHES.matchAll(/^\| `([\w-]+\/[\w-]+\.md)` \| patched \| `([0-9a-f]{64})` \|$/gm)].map((m) => [m[1], m[2]]),
);

function pickerRestore(picker: string): (raw: string | null, count: number) => number {
  const m = picker.match(/const requested = [\s\S]*?\n\s*: 0;/);
  if (!m) throw new Error("PICKER.md restore expression not found");
  const run = new Function("raw", "variants", `${m[0]}\nreturn initial;`) as (raw: string | null, v: unknown[]) => number;
  return (raw, count) => run(raw, Array.from({ length: count }));
}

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
    expect(picker).toContain("/^\\d+$/.test(raw)");
    expect(picker).toMatch(/Number\.isSafeInteger/);
    expect(picker).toMatch(/shiftKey/);
    expect(readFileSync(path.join(ROOT, "emil-design-eng/SKILL.md"), "utf8")).toMatch(/useMotionValue/);
  });

  it("each patched file is byte-identical to its reviewed Layer 2 payload", () => {
    expect([...LAYER2.keys()].sort()).toEqual([...PATCHED].sort());
    for (const f of PATCHED) expect(sha(f), f).toBe(LAYER2.get(f));
  });

  it("the picker's restore code itself falls back to variant 1 for anything out of range or malformed", () => {
    const restore = pickerRestore(readFileSync(path.join(ROOT, "prototype/PICKER.md"), "utf8"));
    expect(["1", "2", "3", "02"].map((v) => restore(v, 3))).toEqual([0, 1, 2, 1]);
    for (const bad of [null, "0", "4", "99", "9007199254740993", "2abc", "2.5", "1e2", " 2", "-2", ""]) {
      expect(restore(bad, 3), String(bad)).toBe(0);
    }
  });

  it("deviation 4's decision: the accepted ?v shape is a complete decimal string, so 02 restores variant 2", () => {
    const accepted = (raw: string) => /^\d+$/.test(raw);
    expect(["2", "02"].every(accepted)).toBe(true);
    expect(["2abc", "2.5", "1e2", " 2", "-2", "0x2", ""].some(accepted)).toBe(false);
  });
});
