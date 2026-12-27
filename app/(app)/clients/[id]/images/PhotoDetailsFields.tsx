"use client";

import { useId } from "react";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";
import { PHOTO_AREA_MAX_LENGTH, PHOTO_SIDES, PHOTO_TITLE_MAX_LENGTH, PHOTO_TYPES, type PhotoDetails } from "./photo-details";

const FIELD = cx("w-full rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING);
const LABEL = "flex min-w-0 flex-col gap-1 text-xs font-medium text-fg-muted";

export function PhotoTextFields({ value, onChange }: {
  value: PhotoDetails;
  onChange: (value: PhotoDetails) => void;
}) {
  return (
    <>
      <label className={`${LABEL} sm:col-span-2`}>
        Title
        <input className={FIELD} value={value.title} maxLength={PHOTO_TITLE_MAX_LENGTH} onChange={(e) => onChange({ ...value, title: e.target.value })} />
      </label>
      <label className={`${LABEL} sm:col-span-2`}>
        Internal notes
        <textarea className={FIELD} rows={3} value={value.note} maxLength={TREATMENT_NOTE_MAX_LENGTH} onChange={(e) => onChange({ ...value, note: e.target.value })} />
      </label>
    </>
  );
}

export function PhotoDetailsFields({ value, onChange, uploadKind }: {
  value: PhotoDetails;
  onChange: (value: PhotoDetails) => void;
  uploadKind?: {
    value: PhotoDetails["kind"] | undefined;
    onChange: (kind: PhotoDetails["kind"] | undefined) => void;
  };
}) {
  const fieldId = useId();
  const kindId = `${fieldId}-photo-type`;
  const sideId = `${fieldId}-photo-side`;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <PhotoTextFields value={value} onChange={onChange} />
      <div className={LABEL}>
        <label htmlFor={kindId}>Photo type</label>
        <select id={kindId} className={FIELD} value={uploadKind ? uploadKind.value ?? "attachment" : value.kind} onChange={(e) => {
          const selection = e.target.value;
          const kind = selection === "attachment" ? undefined : selection as PhotoDetails["kind"];
          if (uploadKind) uploadKind.onChange(kind);
          else if (kind !== undefined) onChange({ ...value, kind });
        }}>
          {uploadKind && <option value="attachment">Use batch label</option>}
          <option value="">Unlabelled</option>
          {Object.entries(PHOTO_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <label className={LABEL}>
        Capture date
        <input className={FIELD} type="date" value={value.takenOn} onChange={(e) => onChange({ ...value, takenOn: e.target.value })} />
      </label>
      <label className={LABEL}>
        Area
        <input className={FIELD} value={value.area} maxLength={PHOTO_AREA_MAX_LENGTH} onChange={(e) => onChange({ ...value, area: e.target.value })} />
      </label>
      <div className={LABEL}>
        <label htmlFor={sideId}>Side</label>
        <select id={sideId} className={FIELD} value={value.side} onChange={(e) => onChange({ ...value, side: e.target.value as PhotoDetails["side"] })}>
          <option value="">Unspecified</option>
          {Object.entries(PHOTO_SIDES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
    </div>
  );
}
