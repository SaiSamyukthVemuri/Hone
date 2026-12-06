import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const EDIT = code("app/(app)/clients/[id]/edit/page.tsx");
const LIST = code("app/(app)/clients/UnarchiveRowControl.tsx");
const ARCHIVE = code("app/(app)/clients/[id]/edit/ArchiveClientControl.tsx");
const FORM = code("app/(app)/clients/UnarchiveClientForm.tsx");

describe("UI-04: both unarchive controls report their own progress", () => {
  it("each uses PendingButton, and no raw submit survives", () => {
    expect(FORM).toMatch(/<PendingButton variant=\{variant\} size=\{size\} busyLabel=\{busyLabel\} pending=\{pending\}>/);
    expect(EDIT).toMatch(/<UnarchiveClientForm action=\{unarchiveClientAction\} clientId=\{id\} variant="secondary" busyLabel="Unarchiving…">/);
    expect(LIST).toMatch(/<UnarchiveClientForm action=\{unarchiveClientAction\} clientId=\{client\.id\} variant="primary" size="sm">/);
    expect(EDIT).not.toContain('type="submit"');
    expect(LIST).not.toContain('type="submit"');
  });

  it("only the EDIT control takes a busyLabel — the dense row must not reflow", () => {
    expect(EDIT).toContain('busyLabel="Unarchiving…"');
    expect(LIST).not.toContain("busyLabel");
  });

  const controlRegion = (src: string) => {
    const i = src.indexOf("<UnarchiveClientForm");
    if (i < 0) throw new Error("unarchive form not found");
    return src.slice(i, src.indexOf("</UnarchiveClientForm>", i) + 22);
  };

  it("the hand-rolled primary is gone from the list row's control", () => {
    const region = controlRegion(LIST);
    expect(region).not.toContain("bg-neutral-900");
    expect(region).not.toContain("dark:bg-white");
    expect(region).not.toContain("hover:bg-neutral-800");
  });

  it("neither control hand-maintains a dark: pair any more", () => {
    expect(controlRegion(EDIT)).not.toContain("dark:");
    expect(controlRegion(LIST)).not.toContain("dark:");
  });

  it("neither control carries ANY className — the primitive owns the paint", () => {
    expect(controlRegion(EDIT)).not.toContain("className");
    expect(controlRegion(LIST)).not.toContain("className");
  });

  it("the PAIR is now consistent: destructive is danger, restorative is not", () => {
    expect(ARCHIVE).toMatch(/<PendingButton variant="danger"/);
    expect(EDIT).not.toMatch(/variant="danger"/);
    expect(LIST).not.toMatch(/variant="danger"/);
  });

  it("the server action and its payload are untouched", () => {
    expect(EDIT).toContain("action={unarchiveClientAction}");
    expect(LIST).toContain("action={unarchiveClientAction}");
    expect(FORM).toMatch(/<input type="hidden" name="client_id" value=\{clientId\} \/>/);
  });

  it("both pages stay SERVER components — the island is PendingButton alone", () => {
    expect(EDIT).not.toMatch(/^\s*["']use client["']/m);
    expect(LIST).not.toMatch(/^\s*["']use client["']/m);
    expect(EDIT).not.toContain("useFormStatus");
    expect(LIST).not.toContain("useFormStatus");
  });

  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).length).toBe(21);
  });
});
