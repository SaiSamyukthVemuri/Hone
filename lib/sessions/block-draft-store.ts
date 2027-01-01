import { resolveDisplayChips } from "@/lib/observation-chips";
import { isLaterality, type BlockArea } from "@/lib/sessions/block-areas";
import { parseKeptReadings, readingsReachedChart, type KeptReadings } from "@/lib/machines/kept-readings";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { BLOCK_DRAFT_PREFIX, isBlockDraftScope, tabStorage } from "@/lib/sessions/block-draft-scope";
import { EMPTY_BLOCK_DRAFT, type BlockDraft } from "@/lib/sessions/block-draft";

export const MAX_STORED_BLOCK_DRAFT_CHARS = 100_000;

const MACHINE_KINDS = ["none", "legacy", "native"] as const;
export type BlockMachineKind = (typeof MACHINE_KINDS)[number];

export type BlockDraftKey = { scope: string; clientId: string; sessionId: string; blockId: string | null };
export type StoredBlockDraft = {
  base: string[];
  savedAt: string;
  machineKind: BlockMachineKind;
  fields: BlockDraft;
  noteFormat?: "literal";
  unconfirmedCreate?: true;
  readings?: KeptReadings;
  readingsOnly?: boolean;
};

const storageKey = (k: BlockDraftKey) => `${BLOCK_DRAFT_PREFIX}${k.scope}|${k.clientId}|${k.sessionId}|${k.blockId ?? "new"}`;

export function clearBlockDraft(key: BlockDraftKey): void {
  try {
    tabStorage()?.removeItem(storageKey(key));
  } catch {
  }
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isAreas = (v: unknown): v is BlockArea[] =>
  Array.isArray(v) && v.every((a) => typeof a === "object" && a !== null && typeof a.area === "string" && isLaterality(a.laterality));

function parseFields(input: unknown): BlockDraft | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const from = input as Record<string, unknown>;
  const out: Record<string, unknown> = { ...EMPTY_BLOCK_DRAFT };
  for (const [name, empty] of Object.entries(EMPTY_BLOCK_DRAFT)) {
    const value = from[name];
    if (value === undefined) continue;
    const ok =
      name === "areas" ? isAreas(value)
      : name === "observationChips" ? isStrings(value)
      : name === "probeInventoryItemId" ? value === null || typeof value === "string"
      : typeof value === typeof empty;
    if (!ok) return null;
    out[name] = value;
  }
  return out as BlockDraft;
}

function parseStored(raw: string): StoredBlockDraft | null {
  if (raw.length > MAX_STORED_BLOCK_DRAFT_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { base, savedAt, machineKind, fields, noteFormat, unconfirmedCreate, readings: rawReadings, readingsOnly } = parsed as Record<string, unknown>;
  if (!isStrings(base) || typeof savedAt !== "string" || Number.isNaN(Date.parse(savedAt))) return null;
  const kind = MACHINE_KINDS.find((k) => k === machineKind);
  const draft = parseFields(fields);
  const readings = rawReadings === undefined ? undefined : parseKeptReadings(rawReadings);
  if (!kind || !draft || readings === null) return null;
  return {
    base, savedAt, machineKind: kind, fields: draft,
    ...(noteFormat === "literal" ? { noteFormat } : {}),
    ...(unconfirmedCreate === true ? { unconfirmedCreate } : {}),
    ...(readings ? { readings, readingsOnly: readingsOnly === true } : {}),
  };
}

// Constraint: Old drafts may have split the saved note into findings before anyone typed.
export function draftNeedsNoteReview(
  draft: StoredBlockDraft,
  saved: { comments: string | null; observation_chips: unknown } | null | undefined,
): boolean {
  if (draft.noteFormat === "literal" || !saved?.comments) return false;
  return resolveDisplayChips(saved.observation_chips, saved.comments).note !== saved.comments;
}

export function readBlockDraft(key: BlockDraftKey): StoredBlockDraft | null {
  if (!isBlockDraftScope(key.scope)) return null;
  let raw: string | null = null;
  try {
    raw = tabStorage()?.getItem(storageKey(key)) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  const stored = parseStored(raw);
  if (!stored) clearBlockDraft(key);
  return stored;
}

export function writeBlockDraft(key: BlockDraftKey, value: StoredBlockDraft): boolean {
  if (!isBlockDraftScope(key.scope)) return false;
  const raw = JSON.stringify(value);
  try {
    if (raw.length > MAX_STORED_BLOCK_DRAFT_CHARS) throw new Error("too_large");
    const s = tabStorage();
    if (!s) return false;
    s.setItem(storageKey(key), raw);
    return true;
  } catch {
    // Constraint: an older copy must not be offered later as if it were the latest text.
    clearBlockDraft(key);
    return false;
  }
}

// Constraint: an identical area in another tab cannot establish that this submission succeeded.
export function markUnconfirmedCreate(key: BlockDraftKey, submitted: StoredBlockDraft): void {
  if (key.blockId !== null || !isBlockDraftScope(key.scope) || submitted.noteFormat !== "literal") return;
  try {
    const s = tabStorage();
    const name = storageKey(key);
    if (!s || s.getItem(name) !== JSON.stringify(submitted)) return;
    const raw = JSON.stringify({ ...submitted, unconfirmedCreate: true });
    if (raw.length <= MAX_STORED_BLOCK_DRAFT_CHARS) s.setItem(name, raw);
  } catch {
    return;
  }
}

export type SavedArea = { version: string; fields: BlockDraft; recorded?: readonly RecordedReading[]; firstPassId?: string | null };
type SavedTarget = Pick<SavedArea, "version" | "firstPassId">;

// Constraint: deleting a pass leaves the block revision intact, so older tabs must not see a matching timestamp.
const editVersion = (version: string | null) => `block:${version ?? ""}`;
const editPass = (id: string | null) => id === null ? "no-pass" : `pass:${id}`;

export function editDraftBase(version: string | null, firstPassId: string | null): string[] {
  return [editVersion(version), editPass(firstPassId)];
}

function sameDraftTarget(base: readonly string[], area: SavedTarget): boolean {
  if (area.firstPassId === undefined) return true;
  return !!area.version && base.length === 2 && base[0].startsWith("block:") && base[0] !== "block:"
    && area.firstPassId !== "" && base[1] === editPass(area.firstPassId);
}

function hasDraftVersion(base: readonly string[], area: SavedTarget): boolean {
  if (area.firstPassId === undefined) return base.includes(area.version);
  return !!area.version && base[0] === editVersion(area.version);
}

export function draftStillCurrent(stored: Pick<StoredBlockDraft, "base">, saved: readonly SavedTarget[]): boolean {
  return saved.every((s) => sameDraftTarget(stored.base, s) && hasDraftVersion(stored.base, s));
}

// Constraint: the server derives the first three from areas and observations; the last two compare unordered.
const COMPARED_APART = new Set<string>(["primaryArea", "side", "reactionType", "observationChips", "areas"]);
const NUMERIC_FIELDS = new Set<keyof BlockDraft>([
  "energyLevel", "minutes", "thermolysisIntensityPercent", "thermolysisDurationSeconds",
  "galvanicMa", "galvanicDurationSeconds", "unitsOfLye", "pulseCount", "pulseDelay",
  "hairsTreated", "toleranceRating",
]);
const normalizedNumber = (v: unknown): string => {
  const s = String(v ?? "").trim();
  return s !== "" && Number.isFinite(Number(s)) ? String(Number(s)) : s;
};
const unordered = (list: readonly string[]): string => JSON.stringify([...list].sort());

export function draftMatchesSaved(draft: BlockDraft, saved: BlockDraft): boolean {
  return (Object.keys(draft) as (keyof BlockDraft)[]).every((k) =>
    COMPARED_APART.has(k) || draft[k] === saved[k]
    || (NUMERIC_FIELDS.has(k) && normalizedNumber(draft[k]) === normalizedNumber(saved[k]))
  )
    && unordered(draft.observationChips) === unordered(saved.observationChips)
    && unordered(draft.areas.map((a) => `${a.area.trim()}:${a.laterality}`)) === unordered(saved.areas.map((a) => `${a.area.trim()}:${a.laterality}`));
}

export function readUnsavedBlockDraft(key: BlockDraftKey, saved: readonly SavedArea[]): StoredBlockDraft | null {
  const stored = readBlockDraft(key);
  if (!stored) return null;
  if (key.blockId === null && stored.noteFormat === "literal" && !stored.unconfirmedCreate) return stored;
  const { readings } = stored;
  const alreadySaved = saved.some((s) => sameDraftTarget(stored.base, s) && !hasDraftVersion(stored.base, s)
    && draftMatchesSaved(stored.fields, s.fields)
    && (!readings || (s.recorded !== undefined && readingsReachedChart(readings, s.recorded))));
  if (alreadySaved) clearBlockDraft(key);
  return alreadySaved ? null : stored;
}
