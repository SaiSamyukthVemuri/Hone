import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// The form-actions pin (tests/source-guards/form-actions-stay-server-actions.test.ts) exempts DeleteSessionForm because it keeps a client function in <form action>.
// That is only safe while the form is NOT in the server-rendered HTML: it opens from a type="button" click, so a no-JS visitor never has a form to submit.
// This pins that condition itself, so the exemption cannot outlive it. If the form ever renders closed-by-default-open, convert it to attach the server action.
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
