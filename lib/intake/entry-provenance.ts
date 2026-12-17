export const PRACTITIONER_ASSISTED_ENTRY = {
  id: "practitioner_assisted_entry",
  mode: "practitioner_assisted",
  version: "v1",
} as const;

export type AssistedActorSnapshot = {
  practitioner_id: string;
  display_name: string;
};

export type AssistedEntryRecord = {
  mode: string;
  version: string;
  started_at: string;
  started_by: AssistedActorSnapshot;
  last_updated_at: string;
  last_updated_by: AssistedActorSnapshot;
  handoff_at?: string;
  handoff_by?: AssistedActorSnapshot;
};

const MAX_FIELD_CHARS = 400;

function boundedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_FIELD_CHARS) return null;
  return trimmed;
}

function normalizeActor(value: unknown): AssistedActorSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const practitionerId = boundedString(raw.practitioner_id);
  const displayName = boundedString(raw.display_name);
  if (!practitionerId || !displayName) return null;
  return { practitioner_id: practitionerId, display_name: displayName };
}

function boundActor(actor: AssistedActorSnapshot): AssistedActorSnapshot {
  return {
    practitioner_id: actor.practitioner_id.slice(0, MAX_FIELD_CHARS),
    display_name: actor.display_name.trim().slice(0, MAX_FIELD_CHARS),
  };
}

function parseStoredRecord(value: unknown): AssistedEntryRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.mode !== PRACTITIONER_ASSISTED_ENTRY.mode) return null;
  const version = boundedString(raw.version);
  const startedAt = boundedString(raw.started_at);
  const lastUpdatedAt = boundedString(raw.last_updated_at);
  const startedBy = normalizeActor(raw.started_by);
  const lastUpdatedBy = normalizeActor(raw.last_updated_by);
  if (!version || !startedAt || !lastUpdatedAt || !startedBy || !lastUpdatedBy) {
    return null;
  }
  const handoffAt = boundedString(raw.handoff_at);
  const handoffBy = normalizeActor(raw.handoff_by);
  const record: AssistedEntryRecord = {
    mode: PRACTITIONER_ASSISTED_ENTRY.mode,
    version,
    started_at: startedAt,
    started_by: startedBy,
    last_updated_at: lastUpdatedAt,
    last_updated_by: lastUpdatedBy,
  };
  if (handoffAt && handoffBy) {
    record.handoff_at = handoffAt;
    record.handoff_by = handoffBy;
  }
  return record;
}

export function recordAssistedEntry(
  existingValue: unknown,
  actor: AssistedActorSnapshot,
  nowIso: string,
): AssistedEntryRecord {
  const existing = parseStoredRecord(existingValue);
  const safeActor = boundActor(actor);
  const base: AssistedEntryRecord = {
    mode: PRACTITIONER_ASSISTED_ENTRY.mode,
    version: PRACTITIONER_ASSISTED_ENTRY.version,
    started_at: existing?.started_at ?? nowIso,
    started_by: existing?.started_by ?? safeActor,
    last_updated_at: nowIso,
    last_updated_by: safeActor,
  };
  if (existing?.handoff_at && existing.handoff_by) {
    base.handoff_at = existing.handoff_at;
    base.handoff_by = existing.handoff_by;
  }
  return base;
}

export function recordAssistedHandoff(
  existingValue: unknown,
  actor: AssistedActorSnapshot,
  nowIso: string,
): AssistedEntryRecord | null {
  const existing = parseStoredRecord(existingValue);
  if (!existing) return null;
  return {
    ...existing,
    version: PRACTITIONER_ASSISTED_ENTRY.version,
    handoff_at: nowIso,
    handoff_by: boundActor(actor),
  };
}

export type AssistedEntryView =
  | { state: "none" }
  | {
      state: "assisted";
      version: string;
      startedAtIso: string;
      startedBy: AssistedActorSnapshot;
      lastUpdatedAtIso: string;
      lastUpdatedBy: AssistedActorSnapshot;
      handoffAtIso: string | null;
      handoffBy: AssistedActorSnapshot | null;
      showLastUpdated: boolean;
    }
  | { state: "unreadable" };

export function readAssistedEntry(
  responses: Record<string, unknown> | null | undefined,
): AssistedEntryView {
  const map =
    responses && typeof responses === "object" && !Array.isArray(responses)
      ? (responses as Record<string, unknown>)
      : {};
  const raw = map[PRACTITIONER_ASSISTED_ENTRY.id];
  if (raw === undefined || raw === null) return { state: "none" };
  const record = parseStoredRecord(raw);
  if (!record) return { state: "unreadable" };
  return {
    state: "assisted",
    version: record.version,
    startedAtIso: record.started_at,
    startedBy: record.started_by,
    lastUpdatedAtIso: record.last_updated_at,
    lastUpdatedBy: record.last_updated_by,
    handoffAtIso: record.handoff_at ?? null,
    handoffBy: record.handoff_by ?? null,
    showLastUpdated:
      record.started_by.practitioner_id !== record.last_updated_by.practitioner_id ||
      record.last_updated_at !== record.started_at,
  };
}

export const ASSISTED_ENTRY_REVIEW_COPY = {
  heading: "Intake entry",
  assistedLead: "Questionnaire answers were recorded with the client by",
  handedOver: "A handover to the client was recorded by",
  handedOverTail:
    "The acknowledgements themselves are recorded separately below.",
  notHandedOver:
    "No handover to the client has been recorded for this intake yet.",
  acknowledgementSeparate:
    "The acknowledgements on the final step are the client's own and are recorded separately below.",
  selfReviewed:
    "This intake was reviewed by the same practitioner who recorded the answers.",
  unreadable:
    "An intake entry record is present but could not be read. Treat the entry attribution for this intake as unknown.",
} as const;
