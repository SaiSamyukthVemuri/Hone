import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { StudioDevice } from "@/lib/machines/selection";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MachineFirstSetupPanel } = await import("@/components/machines/machine-first-setup-panel");

const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const device = (profileId: string): StudioDevice => ({
  deviceId: "d1", studioId: SCOPE.studioId, profileId, profileVersion: 3, displayName: "Unit 1", installedOptions: [], retiredAt: null,
});
const render = (profileId: string) =>
  renderToStaticMarkup(createElement(MachineFirstSetupPanel, { scope: SCOPE, devices: [device(profileId)], initialDeviceId: "d1", catalogue: MACHINE_CATALOGUE }));
describe("Junior and Senior charting", () => {
  it("offers Junior Thermolysis and OmniBlend alongside its existing modes", () => {
    const html = render("dectro-apilus:junior-3g");
    for (const key of ["thermolysis", "flash", "blend", "omniblend", "electrolysis"]) {
      expect(html).toContain(`data-testid="machine-mode-${key}"`);
    }
    expect(html).not.toContain("machine-unsupported-modes");
  });

  it.each(["junior", "senior"])("keeps documentation out of the %s chart", (model) => {
    const html = render(`dectro-apilus:${model}-3g`);
    expect(html).toContain('data-testid="machine-select"');
    expect(html).not.toMatch(/Manufacturer manual|Pending studio confirmation|Profile version/);
  });
});
