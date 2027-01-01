export const CLIENT_DETAIL_FIELDS = ["date_of_birth", "phone", "email", "address"] as const;
export const VISIT_DETAIL_FIELDS = ["practitioner", "treatment_area"] as const;

export type ClientDetailField = (typeof CLIENT_DETAIL_FIELDS)[number];
export type VisitDetailField = (typeof VISIT_DETAIL_FIELDS)[number];
export type UnreadDetail = "client" | "practitioner";

export type RecordDetailGap = {
  sessionId: string;
  clientId: string;
  clientName: string;
  startedAt: string;
  practitionerId?: string | null;
  missingOnClient: ClientDetailField[];
  missingOnVisit: VisitDetailField[];
  unread: UnreadDetail[];
  readOnly: boolean;
};

// Security: these links name the field to fill in and never carry what is stored in it.
export function clientDetailHref(clientId: string, field: ClientDetailField): string {
  return `/clients/${clientId}/edit?focus=${field}`;
}

export function visitDetailHref(clientId: string, sessionId: string, field: VisitDetailField): string {
  return `/clients/${clientId}/sessions/${sessionId}?focus=${field}`;
}

export function focusedClientDetail(raw: unknown): ClientDetailField | null {
  return CLIENT_DETAIL_FIELDS.find((f) => f === raw) ?? null;
}

export function focusedVisitDetail(raw: unknown): VisitDetailField | null {
  return VISIT_DETAIL_FIELDS.find((f) => f === raw) ?? null;
}

export function clientDetailInputId(field: ClientDetailField): string {
  return `client-${field}`;
}

export const PERFORMER_INPUT_ID = "performer";
export const LASER_ZONE_INPUT_ID = "laser-zone";

export function visitDetailToReveal(
  raw: unknown,
  visit: { id: string; modality: string; performerId: string | null; areaCount: number; readOnly: boolean },
): { field: VisitDetailField; targetId: string } | null {
  const field = focusedVisitDetail(raw);
  if (!field || visit.readOnly) return null;
  if (field === "practitioner") return visit.performerId ? null : { field, targetId: PERFORMER_INPUT_ID };
  if (visit.areaCount > 0) return null;
  return { field, targetId: visit.modality === "laser" ? LASER_ZONE_INPUT_ID : `area-new-${visit.id}-add` };
}
