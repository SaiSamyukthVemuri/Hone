import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";
import { treatmentPhotoAreaLabel, type SessionBlockAreaInput } from "./photo-context";

export const PHOTO_TITLE_MAX_LENGTH = 120;
export const PHOTO_AREA_MAX_LENGTH = 80;
export const PHOTO_TYPES = { before: "Before", after: "After", other: "Other" } as const;
export const PHOTO_SIDES = { left: "Left", right: "Right", bilateral: "Both sides", center: "Center", "n/a": "Not applicable" } as const;

export type PhotoDetails = {
  title: string;
  note: string;
  area: string;
  side: keyof typeof PHOTO_SIDES | "";
  takenOn: string;
  kind: keyof typeof PHOTO_TYPES | "";
};

type PhotoGalleryFields = {
  photo_title?: string | null;
  photo_area?: string | null;
  photo_side?: PhotoDetails["side"] | null;
  photo_taken_on?: string | null;
  gallery_stage?: PhotoDetails["kind"] | null;
};

export type PhotoDetailsRow = PhotoGalleryFields & {
  practitioner_note?: string | null;
  capture_stage?: "before" | "after" | null;
  treatment_photo_gallery_details?: GalleryAnnotationRow | GalleryAnnotationRow[] | null;
};

type GalleryAnnotationRow = PhotoGalleryFields & {
  gallery_note: string | null;
};

export type HistoricalPhotoDetails = {
  annotation: PhotoDetails;
  note: string;
  stage: "before" | "after" | null;
};

export function photoDetailsFromRow(row: PhotoDetailsRow): PhotoDetails {
  return {
    title: row.photo_title ?? "",
    note: row.practitioner_note ?? "",
    area: row.photo_area ?? "",
    side: row.photo_side ?? "",
    takenOn: row.photo_taken_on ?? "",
    kind: row.capture_stage ?? row.gallery_stage ?? "",
  };
}

export function photoPresentationDetails(row: PhotoDetailsRow, recordStatus: string | null | undefined): {
  details: PhotoDetails;
  history: HistoricalPhotoDetails | null;
} {
  const original = photoDetailsFromRow(row);
  if (recordStatus !== "finalized" && recordStatus !== "void") return { details: original, history: null };
  const relation = row.treatment_photo_gallery_details;
  const gallery = Array.isArray(relation) ? relation[0] : relation;
  const annotation = gallery
    ? photoDetailsFromRow({ ...gallery, practitioner_note: gallery.gallery_note })
    : photoDetailsFromRow({ gallery_stage: original.kind });
  return {
    details: {
      title: annotation.title || original.title,
      note: annotation.note,
      area: annotation.area || original.area,
      side: annotation.side || original.side,
      takenOn: annotation.takenOn || original.takenOn,
      kind: annotation.kind,
    },
    history: { annotation, note: original.note, stage: row.capture_stage ?? null },
  };
}

export function photoDetailsArgs(raw: Record<keyof PhotoDetails, unknown>) {
  const read = (field: keyof PhotoDetails) => typeof raw[field] === "string" ? raw[field].trim() : "";
  const title = read("title");
  const note = read("note");
  const area = read("area");
  const side = read("side");
  const takenOn = read("takenOn");
  const kind = read("kind");
  if (title.length > PHOTO_TITLE_MAX_LENGTH) return { error: `Use at most ${PHOTO_TITLE_MAX_LENGTH} characters for the title.` };
  if (note.length > TREATMENT_NOTE_MAX_LENGTH) return { error: `Use at most ${TREATMENT_NOTE_MAX_LENGTH} characters for notes.` };
  if (area.length > PHOTO_AREA_MAX_LENGTH) return { error: `Use at most ${PHOTO_AREA_MAX_LENGTH} characters for the area.` };
  if (side && !Object.hasOwn(PHOTO_SIDES, side)) return { error: "Choose a valid side." };
  if (kind && !Object.hasOwn(PHOTO_TYPES, kind)) return { error: "Choose a valid photo type." };
  if (takenOn) {
    const date = new Date(`${takenOn}T00:00:00Z`);
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(takenOn) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== takenOn) {
      return { error: "Enter a valid capture date." };
    }
  }
  return { data: { p_title: title || null, p_note: note || null, p_area: area || null, p_side: side || null, p_taken_on: takenOn || null, p_kind: kind || null } };
}

export function photoEditStart({ details, history }: { details: PhotoDetails; history?: HistoricalPhotoDetails | null }): PhotoDetails {
  return history?.annotation ?? details;
}

export function photoDetailsExpected(started: PhotoDetails) {
  return {
    title: started.title || null, note: started.note || null, area: started.area || null,
    side: started.side || null, taken_on: started.takenOn || null, kind: started.kind || null,
  };
}

export function photoDetailsSentBefore(raw: unknown) {
  if (typeof raw !== "string") return null;
  try {
    const { data } = photoDetailsArgs(JSON.parse(raw));
    return data ? { title: data.p_title, note: data.p_note, area: data.p_area, side: data.p_side, taken_on: data.p_taken_on, kind: data.p_kind } : null;
  } catch {
    return null;
  }
}

export function photoDetailsSummary(details: PhotoDetails): string {
  return [
    details.title, details.note, details.kind && PHOTO_TYPES[details.kind], details.takenOn,
    details.area, details.side && PHOTO_SIDES[details.side],
  ].filter(Boolean).join("\n");
}

export function photoAreaDescription(
  details: PhotoDetails,
  sessionBlockId: string | null,
  block: SessionBlockAreaInput,
  { includeScope = false }: { includeScope?: boolean } = {},
): string | null {
  const area = details.area || treatmentPhotoAreaLabel(sessionBlockId, block, {
    omitLaterality: Boolean(details.side),
    includeScope,
  });
  return [area, details.side ? PHOTO_SIDES[details.side] : null].filter(Boolean).join(" · ") || null;
}
