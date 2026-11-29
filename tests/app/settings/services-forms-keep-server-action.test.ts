import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// HON-124 item 20 / Codex P2 on #1838. Every services form keeps its server action attached to <form action> DIRECTLY, so before hydration or without JS
// the browser's own post still reaches it. A client function in that slot is not a server-action reference and would do nothing there. With JS, the submit
// handler prevents that post and reads the ActionResult itself.
const ROOT = path.resolve(__dirname, "../../..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const read = (p: string) => strip(readFileSync(path.join(ROOT, p), "utf8"));

describe("services forms keep the server action attached", () => {
  const files = ["app/(app)/settings/services/ServiceOrderList.tsx", "app/(app)/settings/services/ServiceFormControls.tsx"];
  for (const file of files) {
    it(`${file}: no <form action> is an inline client function`, () => {
      const src = read(file);
      expect(src.match(/<form\b/g)?.length ?? 0).toBeGreaterThan(0);
      expect(src, "an inline async/arrow action on a <form>").not.toMatch(/<form\b[^>]*\baction=\{\s*(?:async\s*)?\(/);
    });
  }
  it("ServiceSaveForm and ServiceVisibilityForm attach their action prop and read the result in a submit handler", () => {
    const save = read(files[0]);
    expect(save).toMatch(/action=\{saveAction as unknown as/);
    expect(save).toMatch(/onSubmitCapture=\{async/);
    const vis = read(files[1]);
    expect(vis).toMatch(/action=\{action as unknown as/);
    expect(vis).toMatch(/onSubmit=\{async \(event\) => \{\s*event\.preventDefault\(\)/);
  });
  it("negative control: the matcher refuses an inline client action", () => {
    expect('<form action={async (formData) => { await go(formData); }}>').toMatch(/<form\b[^>]*\baction=\{\s*(?:async\s*)?\(/);
  });
});
