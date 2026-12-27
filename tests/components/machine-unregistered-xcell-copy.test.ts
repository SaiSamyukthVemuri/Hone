import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MachineFirstSetupPanel } from "@/components/machines/machine-first-setup-panel";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { NO_MACHINE_READY } from "@/lib/machines/enabled-machines";

const panel = (over: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(MachineFirstSetupPanel, {
    scope: { studioId: "s", practitionerId: "p" }, devices: [], catalogue: MACHINE_CATALOGUE, canManageMachines: true,
    inventoryReason: NO_MACHINE_READY, ...over,
  } as never));
const xcell = { profileId: "dectro-apilus:xcell", label: "xCell" };

describe("a studio whose xCell has no registered unit is not asked to register it", () => {
  it("on a new area that starts on it, and on one where the practitioner has not chosen yet", () => {
    for (const initialLegacyChosen of [true, false]) {
      const out = panel({ legacyMachine: xcell, initialLegacyChosen });
      expect(out).toContain('data-testid="machine-select"');
      expect(out).not.toMatch(/regist/i);
    }
  });
  it("control: a studio with no machine to choose at all still reads why", () => {
    expect(panel({ legacyMachine: null })).toContain(NO_MACHINE_READY);
  });
});
