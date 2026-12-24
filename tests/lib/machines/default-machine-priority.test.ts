import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newAreaPreselect, type Preselect } from "@/lib/machines/preselect";

const CONNECTED = readFileSync("components/machines/machine-first-setup-connected.tsx", "utf8");
const ACTIONS = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts", "utf8");

const studioDefault: Preselect = { kind: "native", deviceId: "unit-default" };
const sole: Preselect = { kind: "native", deviceId: "unit-sole" };

describe("new treatment area: Sam's machine priority (HON-129, 17 Dec)", () => {
  it("the studio default comes before the sole eligible machine, then manual", () => {
    expect(newAreaPreselect(studioDefault, sole)).toEqual(studioDefault);
    expect(newAreaPreselect(null, sole)).toEqual(sole);
    expect(newAreaPreselect(null, null)).toBeNull();
  });

  it("the sole-machine preselect applies in both chart views, through the one priority helper", () => {
    expect(CONNECTED).toContain("newAreaPreselect(");
    expect(CONNECTED).not.toMatch(/isNewView \? preselectOnlyChoice/);
  });

  it("the studio default is the one on the Machines card; no stored unit default outranks it (owner decision, 24 Dec)", () => {
    expect(ACTIONS).toContain("    defaultMachine: enabledOnly.defaultMachine,\n  };");
    expect(ACTIONS).not.toMatch(/studio_default_machine|resolveStudioDefault/);
  });

  it("carry-forward reads this session's areas only; an earlier visit's machine no longer outranks the defaults", () => {
    expect(ACTIONS).toContain("const last = await readClientLastMachine(input.clientId, { sessionId: input.sessionId });\n    clientLastMachine = validateClientLastMachine({\n      last,\n");
  });
});
