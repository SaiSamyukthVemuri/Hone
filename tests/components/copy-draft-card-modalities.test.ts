import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyDraftCard } from "@/components/copy-draft-card";
import type { CopyAreaDraft } from "@/lib/sessions/whole-session-copy";

function draft(mode: string, apilusModality: string): CopyAreaDraft {
  return {
    key: "b1",
    primaryArea: "Chin",
    side: null,
    customAreaDetail: null,
    areas: [{ area: "Chin", laterality: "none" }],
    setup: {
      mode,
      apilusModality,
      energyLevel: "",
      probeKey: "",
      machineFrequency: "",
      thermolysisIntensityPercent: "",
      thermolysisDurationSeconds: "",
      galvanicMa: "",
      galvanicDurationSeconds: "",
      unitsOfLye: "",
      pulseCount: "",
      pulseDelay: "",
      probeLotNumber: "",
      probeInventoryItemId: null,
      probeLotConfirmed: false,
    },
    probe: {
      probe_brand: null,
      probe_material: null,
      probe_piece_type: null,
      probe_shank: null,
      probe_size_value: null,
      probe_length: null,
      probe_label: null,
    },
  };
}

function offered(mode: string, stored: string): string[] {
  const html = renderToStaticMarkup(
    createElement(CopyDraftCard, { draft: draft(mode, stored), onChange: () => {}, onRemove: () => {} }),
  );
  const select = /<select[^>]*data-testid="copy-draft-b1-apilus"[^>]*>([\s\S]*?)<\/select>/.exec(html);
  expect(select, "modality select not rendered").not.toBeNull();
  return [...select![1].matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]).filter(Boolean);
}

describe("Copy last visit card offers the xCell modalities, like the chart (HON-81, HON-129)", () => {
  it("thermolysis offers no MicroFlash and no Flash", () => {
    expect(offered("thermo", "")).toEqual(["Picoflash", "Meloflash", "Multiplex", "Synchro"]);
  });

  it("blend keeps every xCell blend", () => {
    expect(offered("blend", "")).toEqual(["Picoblend", "Omniblend", "Multiblend", "Evolublend", "Synchroblend"]);
  });

  it("a copied MicroFlash setting is still offered, so it shows selected and copies unchanged", () => {
    expect(offered("thermo", "Microflash")).toEqual(["Picoflash", "Meloflash", "Multiplex", "Synchro", "Microflash"]);
  });
});
