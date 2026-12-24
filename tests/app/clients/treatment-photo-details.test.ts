import { describe, expect, it } from "vitest";
import { photoAreaDescription, photoDetailsArgs, photoDetailsFromRow, photoPresentationDetails } from "@/app/(app)/clients/[id]/images/photo-details";

const empty = photoDetailsFromRow({});

describe("photo details", () => {
  it("keeps multi-line notes and does not invent a title from an uploaded filename", () => {
    expect(photoDetailsArgs({ ...empty, note: "  Visible healing\nCompare again at next visit.  " }).data).toEqual({
      p_title: null, p_note: "Visible healing\nCompare again at next visit.", p_area: null, p_side: null, p_taken_on: null, p_kind: null,
    });
  });

  it("checks capture days, types and sides rather than silently accepting a different date", () => {
    expect(photoDetailsArgs({ ...empty, takenOn: "2026-02-29" }).error).toBe("Enter a valid capture date.");
    expect(photoDetailsArgs({ ...empty, takenOn: "2024-02-29" }).data?.p_taken_on).toBe("2024-02-29");
    expect(photoDetailsArgs({ ...empty, kind: "invalid" }).error).toBe("Choose a valid photo type.");
    expect(photoDetailsArgs({ ...empty, side: "constructor" }).error).toBe("Choose a valid side.");
  });

  it("preserves existing clinical labels and supports general photos and explicit Other", () => {
    expect(photoDetailsFromRow({ capture_stage: "before", gallery_stage: "other" }).kind).toBe("before");
    expect(photoDetailsFromRow({ gallery_stage: "before" }).kind).toBe("before");
    expect(photoDetailsFromRow({ gallery_stage: "other" }).kind).toBe("other");
  });

  it("uses the photo's side with the inherited area in both galleries", () => {
    const block = { primary_area: "Cheek", side: "left", custom_area_detail: null } as const;
    expect(photoAreaDescription(empty, "block-a", block)).toBe("Left Cheek");
    const override = { ...empty, side: "right" } as const;
    expect(photoAreaDescription(override, "block-a", block)).toBe("Cheek · Right");
    expect(photoAreaDescription(override, "block-a", block, { includeScope: true })).toBe("Treatment area: Cheek · Right");
    expect(photoAreaDescription({ ...empty, area: "Upper lip", side: "bilateral" }, "block-a", block)).toBe("Upper lip · Both sides");
    expect(photoAreaDescription({ ...empty, side: "center" }, null, null)).toBe("Center");
  });

  it("keeps historical chart details separate from new gallery annotations", () => {
    const original = { capture_stage: "before" as const, practitioner_note: "Original chart note", photo_title: "Original title" };
    const firstEdit = photoPresentationDetails(original, "finalized");
    expect(firstEdit.history).toEqual({ annotation: { ...empty, kind: "before" }, note: "Original chart note", stage: "before" });
    expect(firstEdit.details).toMatchObject({ title: "Original title", kind: "before", note: "" });

    const saved = photoPresentationDetails({ ...original, treatment_photo_gallery_details: [{
      photo_title: "Gallery title", gallery_note: "New gallery note\nSecond line", gallery_stage: "other",
    }] }, "void");
    expect(saved.details).toMatchObject({ title: "Gallery title", note: "New gallery note\nSecond line", kind: "other" });
    expect(saved.history).toMatchObject({ note: "Original chart note", stage: "before" });
    expect(photoPresentationDetails(original, "draft").history).toBeNull();
    expect(photoPresentationDetails(original, "draft").details.note).toBe("Original chart note");
  });
});

it.each(["finalized", "void"])("respects a cleared gallery label on a %s chart without changing its stage", (status) => {
  for (const stage of ["before", "after"] as const) {
    const row = { capture_stage: stage, practitioner_note: "Chart only" };
    expect(photoPresentationDetails({ ...row, treatment_photo_gallery_details: [] }, status).details.kind).toBe(stage);
    const saved = { gallery_stage: null, gallery_note: "Gallery only" };
    for (const relation of [saved, [saved]]) {
      const { details, history } = photoPresentationDetails({ ...row, treatment_photo_gallery_details: relation }, status);
      expect(details.kind).toBe("");
      expect(history?.annotation.kind).toBe("");
      expect(history?.stage).toBe(stage);
      expect(history?.note).toBe("Chart only");
    }
  }
});
