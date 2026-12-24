import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
// The export notes describe the database table to developers and are never shown.
const FILES = ["app", "components", "lib"].flatMap(sources).filter((f) => f !== "lib/export/resource-registry.ts").map((f) => [f, readFileSync(f, "utf8")] as const);

const REGISTRATION = [
  /register_studio_machine|registerStudioMachine|registerMachineAction|MachineRegister|machine-register/,
  /\bregister(ing)? (a|an|your|its|another|the)?\s*(new )?machines?\b/i,
  /\bmachine registration\b|\bregistered machines\b|\bmachines? registered\b/i,
];
const registers = (text: string) => REGISTRATION.some((r) => r.test(text));
const DEFAULT_CONTROL = />\s*(Studio )?default machine\s*</gi;

describe("machine registration does not come back (owner decision, 24 Dec 2026)", () => {
  it("CONTROL: the patterns know the removed form, its action and its words", () => {
    for (const text of ["<MachineRegisterForm models={models} />", "Register a machine", "Register machine", "Registered machines", "No machines registered yet.", 'data-testid="machine-register-form"', 'db.rpc("register_studio_machine"', "you can register its machines"]) {
      expect(registers(text), text).toBe(true);
    }
    expect(registers("Turn on a machine in Settings, Machines")).toBe(false);
  });
  it("no page, component or library registers a machine or asks for it", () => {
    expect(FILES.length).toBeGreaterThan(500);
    expect(FILES.filter(([, text]) => registers(text)).map(([f]) => f)).toEqual([]);
    expect(existsSync("components/machines/machine-register-form.tsx")).toBe(false);
  });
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
