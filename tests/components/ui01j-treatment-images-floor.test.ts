import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buttonClasses } from "@/components/ui/button";

const ROOT = process.cwd();
const FILE = "app/(app)/clients/[id]/images/TreatmentImagesManager.tsx";
const read = () => readFileSync(join(ROOT, FILE), "utf8");

describe("UI-01J: the seven short controls are on the primitive", () => {
  it("converts exactly seven call sites", () => {
    const src = read();
    expect((src.match(/<Button\b/g) ?? []).length).toBe(7);
    expect((src.match(/<\/Button>/g) ?? []).length).toBe(7);
  });

  it("leaves no hand-rolled short recipe behind", () => {
    const src = read();
    expect(src).not.toMatch(/px-3 py-1\b(?![.\d])/);
    expect(src).not.toMatch(/className="rounded-md bg-neutral-900 px-4 py-2/);
    expect(src).not.toMatch(/className="text-neutral-500 underline/);
  });

  it("the file no longer declares a focus indicator of its own", () => {
    expect(read()).not.toMatch(/focus-visible:/);
    expect(read()).not.toMatch(/outline-none/);
  });
});

describe("UI-01J: the thumbnail wrapper is deliberately NOT converted", () => {
  it("keeps its plain <button> around the <img>", () => {
    const src = read();
    expect((src.match(/<button\b/g) ?? []).length).toBe(0);
    const cell = readFileSync(join(ROOT, "app/(app)/clients/[id]/images/GridPhoto.tsx"), "utf8");
    expect((cell.match(/<button\b/g) ?? []).length).toBe(1);
    expect(cell).toMatch(/className="block overflow-hidden rounded-md"/);
    expect(cell).toMatch(/aria-label="View larger treatment photo"/);
  });
});

describe("UI-01J: the primitive supplies what the recipes lacked", () => {
  it("every variant used carries the floor and the canonical ring", () => {
    for (const variant of ["primary", "secondary", "quiet"] as const) {
      for (const size of ["sm", "md"] as const) {
        const cls = buttonClasses({ variant, size });
        expect(cls).toContain("min-h-[44px]");
        expect(cls).toContain("inline-flex");
        expect(cls).toContain("focus-visible:ring-2");
        expect(cls).not.toMatch(/(^|\s)focus:/);
      }
    }
  });
});

describe("UI-01J: intent and behaviour preserved", () => {
  it("Archive reports in-flight through the primitive, per image", () => {
    const src = read();
    expect(src).toMatch(/pending=\{busyId === img\.id\}/);
    expect(src).toMatch(/busyLabel="Archiving…"/);
  });

  it("the upload submit keeps its count-aware label AND gains a busy label", () => {
    const src = read();
    expect(src).toMatch(/busyLabel="Uploading…"/);
    expect(src).toMatch(/Attach \$\{selectedFiles\.length\} images/);
    expect(src).toMatch(/"Attach image"/);
    expect(src).toMatch(/type="submit"/);
    expect(src).toMatch(/disabled=\{selectedFiles\.length === 0\}/);
  });

  it("note save/cancel keep their emphasis and their pending gate", () => {
    const src = read();
    expect(src).toMatch(/variant="primary"[\s\S]{0,120}busyLabel="Saving…"/);
    expect(src).toMatch(/variant="secondary"[\s\S]{0,80}disabled=\{pending\}/);
  });

  it("the two text actions keep their underline affordance", () => {
    expect((read().match(/className="underline"/g) ?? []).length).toBe(2);
  });

  it("the close-preview control keeps its accessible name and shrink-0", () => {
    const src = read();
    expect(src).toMatch(/aria-label="Close preview"/);
    expect(src).toMatch(/className="shrink-0"/);
  });
});

describe("UI-01J: no new primitive", () => {
  it("components/ui/button.tsx is imported, not altered", () => {
    const prim = readFileSync(join(ROOT, "components/ui/button.tsx"), "utf8");
    expect(prim).toContain("export function Button");
    expect(prim).toMatch(/disabled=\{disabled \|\| pending\}/);
    expect(prim).toMatch(/aria-busy=\{pending \|\| undefined\}/);
  });
});

describe("FETT photos: the remaining photo controls reach the floor", () => {
  it.each([
    ["Choose images", "Choose treatment images", "file"],
    ["Take photo", "Take a treatment photo", "cameraFile"],
  ])("the %s native file target inherits the shared 44px floor", (text, accessibleName, name) => {
    const pickers = [...read().matchAll(/<label\b([^>]*?)>\s*(Take photo|Choose images)\s*<input\b([^>]*?)\/>\s*<\/label>/g)];
    const picker = pickers.find((match) => match[2] === text);
    expect(picker, `the ${text} label/input pair`).toBeDefined();
    const label = picker![1];
    const input = picker![3];
    const classes = label.match(/className=\{buttonClasses\(\{ className: "([^"]*)" \}\)\}/);
    expect(classes, "label uses the actual shared button class recipe").toBeTruthy();
    expect(classes![1]).toContain("min-h-[44px]");
    const cls = buttonClasses({ className: classes![1] });
    for (const required of ["min-h-[44px]", "inline-flex", "items-center", "relative", "focus-within:outline-2"]) {
      expect(cls).toContain(required);
    }
    expect(input).toContain('type="file"');
    expect(input).toContain(`name="${name}"`);
    expect(input).toContain(`aria-label="${accessibleName}"`);
    expect(input).toContain('className="absolute inset-0 h-full min-h-[44px] w-full cursor-pointer opacity-0 disabled:cursor-wait"');
    expect(input).toContain("disabled={uploading}");
    expect(input).toContain("onChange={onPick}");
  });

  it("each attach-as radio row is a 44px flex target", () => {
    const src = read();
    const row = src.match(/<label\s+key=\{value\}\s+className="([^"]*)"/);
    expect(row, "the radio row label").toBeTruthy();
    const cls = (row as RegExpMatchArray)[1];
    expect(cls).toContain("min-h-[44px]");
    expect(cls).toMatch(/(^|\s)flex(\s|$)/);
  });

  it("both the session and the treatment-area selects carry the floor", () => {
    const selects = [...read().matchAll(/<select[\s\S]*?className="([^"]*)"/g)].map((m) => m[1]);
    expect(selects).toHaveLength(2);
    for (const cls of selects) expect(cls).toContain("min-h-[44px]");
  });
});

describe("FETT photos: editable note touch floor", () => {
  it("the note textarea has an explicit 44px minimum", () => {
    const textarea = read().match(/<textarea[\s\S]*?className="([^"]*)"/);
    expect(textarea, "editable photo note").toBeTruthy();
    expect(textarea![1]).toContain("min-h-[44px]");
  });
});
