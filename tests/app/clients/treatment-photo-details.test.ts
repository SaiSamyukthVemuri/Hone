import { describe, expect, it } from "vitest";
import { photoAreaDescription, photoDetailsArgs, photoDetailsFromRow } from "@/app/(app)/clients/[id]/images/photo-details";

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
    expect(photoAreaDescription({ ...empty, side: "left" }, "Cheek")).toBe("Cheek · Left");
    expect(photoAreaDescription({ ...empty, area: "Upper lip", side: "bilateral" }, "Cheek")).toBe("Upper lip · Both sides");
    expect(photoAreaDescription(empty, "Cheek")).toBe("Cheek");
  });
});
