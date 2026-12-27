import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
// The export notes describe the database table to developers and are never shown.
const FILES = ["app", "components", "lib"].flatMap(sources).filter((f) => f !== "lib/export/resource-registry.ts").map((f) => [f, readFileSync(f, "utf8")] as const);

const DEFAULT_CONTROL = />\s*(Studio )?default machine\s*</gi;

describe("machine settings", () => {
  it("one control sets the default machine: the list on the Machines card", () => {
    const labels = FILES.flatMap(([f, text]) => [...text.matchAll(DEFAULT_CONTROL)].map(() => f));
    expect(labels).toEqual(["components/machines/studio-machines-form.tsx"]);
  });
  it("the Machines page draws the card and nothing else that takes input", () => {
    const page = readFileSync("app/(app)/settings/machines/page.tsx", "utf8");
    const drawn = [...page.matchAll(/<([A-Z]\w*)[\s>]/g)].map((m) => m[1]).filter((n) => n !== "StudioMachineRow");
    expect([...new Set(drawn)].sort()).toEqual(["OwnerOnlyNotice", "StudioMachinesForm"]);
    expect(page).not.toMatch(/<(form|input|select|button|textarea)\b/);
  });
});
