import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/DeleteSessionForm.tsx", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

describe("DeleteSessionForm is not in the initial HTML", () => {
  it("starts closed, and returns the open button (no <form>) before any <form is reached", () => {
    expect(src).toMatch(/const \[open, setOpen\] = useState\(false\)/);
    const guard = src.search(/if \(!open\) \{\s*return \(/);
    const form = src.indexOf("<form");
    expect(guard, "an early return while closed").toBeGreaterThan(-1);
    expect(form, "the form exists").toBeGreaterThan(-1);
    expect(guard, "the closed return comes before the form").toBeLessThan(form);
    const closedBranch = src.slice(guard, form);
    expect(closedBranch).toMatch(/type="button"/);
    expect(closedBranch).toMatch(/onClick=\{\(\) => setOpen\(true\)\}/);
    expect(closedBranch).not.toContain("<form");
  });
  it("negative control: a form that starts open fails the first condition", () => {
    expect("const [open, setOpen] = useState(true)").not.toMatch(/const \[open, setOpen\] = useState\(false\)/);
  });
});
