export type ClinicalNoteExportSource = {
  id: string;
  client_id: string;
  practitioner_id: string;
  kind: string;
  body: string;
  areas: string[] | null;
  occurred_at: string;
  supersedes_note_id: string | null;
  created_at: string;
};

export const CLINICAL_NOTES_CSV_HEADERS = [
  "id",
  "client_id",
  "client_name",
  "client_preferred_name",
  "practitioner_id",
  "practitioner_display_name",
  "kind",
  "body",
  "areas",
  "occurred_at",
  "created_at",
  "supersedes_note_id",
] as const;

export const CLINICAL_NOTES_CSV_FILENAME = "client_clinical_notes.csv";

export function buildClinicalNoteExportRows(
  notes: ReadonlyArray<ClinicalNoteExportSource>,
  maps: {
    clientNameById: ReadonlyMap<string, string>;
    clientPreferredNameById: ReadonlyMap<string, string>;
    practitionerNameById: ReadonlyMap<string, string>;
  },
): Record<string, unknown>[] {
  return notes.map((n) => ({
    id: n.id,
    client_id: n.client_id,
    client_name: maps.clientNameById.get(n.client_id) ?? null,
    client_preferred_name: maps.clientPreferredNameById.get(n.client_id) ?? null,
    practitioner_id: n.practitioner_id,
    practitioner_display_name:
      maps.practitionerNameById.get(n.practitioner_id) ?? null,
    kind: n.kind,
    body: n.body,
    areas: n.areas ?? [],
    occurred_at: n.occurred_at,
    created_at: n.created_at,
    supersedes_note_id: n.supersedes_note_id,
  }));
}
