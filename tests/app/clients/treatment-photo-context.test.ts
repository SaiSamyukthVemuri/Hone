import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  treatmentPhotoScopeLabel,
  treatmentPhotoAreaLabel,
} from "@/app/(app)/clients/[id]/images/photo-context";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
describe("treatmentPhotoScopeLabel (most-specific scope wins)", () => {
  it("client-only → 'Client photo'", () => {
    expect(
      treatmentPhotoScopeLabel({ sessionId: null, sessionBlockId: null }),
    ).toBe("Client photo");
  });
  it("session attached → 'Session photo'", () => {
    expect(
      treatmentPhotoScopeLabel({ sessionId: "s1", sessionBlockId: null }),
    ).toBe("Session photo");
  });
  it("block attached → 'Treatment area photo' (even with a session)", () => {
    expect(
      treatmentPhotoScopeLabel({ sessionId: "s1", sessionBlockId: "b1" }),
    ).toBe("Treatment area photo");
    expect(
      treatmentPhotoScopeLabel({ sessionId: null, sessionBlockId: "b1" }),
    ).toBe("Treatment area photo");
  });
});
describe("treatmentPhotoAreaLabel", () => {
  it("no attached block → no area tag (null)", () => {
    expect(treatmentPhotoAreaLabel(null, null)).toBeNull();
  });
  it("block attached but no area recorded → 'Area not recorded'", () => {
    expect(treatmentPhotoAreaLabel("b1", null)).toBe("Area not recorded");
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "   ",
        side: null,
        custom_area_detail: null,
      }),
    ).toBe("Area not recorded");
  });
  it("block with a primary area → 'Treatment area: <area>'", () => {
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "Chin",
        side: null,
        custom_area_detail: null,
      }),
    ).toBe("Treatment area: Chin");
  });
  it("laterality is in the label prefix + custom detail appended; n/a has no prefix", () => {
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "Underarms",
        side: "bilateral",
        custom_area_detail: null,
      }),
    ).toBe("Treatment area: Bilateral Underarms");
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "Chin",
        side: "left",
        custom_area_detail: "under-chin",
      }),
    ).toBe("Treatment area: Left Chin · under-chin");
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "Lip",
        side: "n/a",
        custom_area_detail: null,
      }),
    ).toBe("Treatment area: Lip");
  });
  it("migration 0128: a multi-area block's photo shows EVERY area, not just the first", () => {
    expect(
      treatmentPhotoAreaLabel("b1", {
        primary_area: "Cheeks",
        side: null,
        custom_area_detail: null,
        structured_areas: [
          { area: "Cheeks", laterality: "left" },
          { area: "Sideburns", laterality: "right" },
        ],
      }),
    ).toBe("Treatment area: Left Cheeks · Right Sideburns");
  });
  it("can describe inherited areas without the block's sides when a photo supplies its own", () => {
    expect(treatmentPhotoAreaLabel("b1", {
      primary_area: "Cheek", side: "left", custom_area_detail: "upper",
      structured_areas: [
        { area: "Cheek", laterality: "left" }, { area: "Cheek", laterality: "right" },
        { area: "Upper lip", laterality: "midline" },
      ],
    }, { omitLaterality: true })).toBe("Treatment area: Cheek · Upper lip · upper");
    expect(treatmentPhotoAreaLabel("b2", { primary_area: "Cheek", side: "left", custom_area_detail: null },
      { omitLaterality: true, includeScope: false })).toBe("Cheek");
  });
});
describe("UI wiring: context tags rendered, no raw IDs/paths/URLs", () => {
  const PAGE = read("app/(app)/clients/[id]/images/page.tsx");
  const MANAGER = read(
    "app/(app)/clients/[id]/images/TreatmentImagesManager.tsx",
  );
  it("page computes labels server-side and embeds the session block area", () => {
    expect(PAGE).toMatch(/treatmentPhotoScopeLabel/);
    expect(PAGE).toMatch(/photoAreaDescription\(details, m\.session_block_id, block, \{ includeScope: true \}\)/);
    expect(PAGE).toMatch(/session_blocks \( primary_area, side, custom_area_detail \)/);
    expect(PAGE).toMatch(/getSessionBlockAreasByBlockIds/);
    expect(PAGE).toMatch(/structured_areas/);
  });
  it("manager renders ContextTags on cards and in the modal", () => {
    expect(MANAGER).toMatch(/function ContextTags/);
    expect((MANAGER.match(/<ContextTags/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(MANAGER).toMatch(/scopeLabel/);
    expect(MANAGER).toMatch(/areaLabel/);
    expect(MANAGER).toMatch(/Clinical reference/);
  });
  it("manager never receives raw IDs / storage paths (labels only)", () => {
    expect(MANAGER).not.toMatch(/session_id|session_block_id/);
    expect(MANAGER).not.toMatch(/storage_path|storage_bucket/);
    expect(MANAGER).not.toMatch(/"treatment-images"|signedUrl/);
  });
});
