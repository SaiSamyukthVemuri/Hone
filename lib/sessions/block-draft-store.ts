import { isLaterality, type BlockArea } from "@/lib/sessions/block-areas";
import { EMPTY_BLOCK_SETUP_DRAFT, type BlockSetupDraft } from "@/lib/sessions/block-setup-draft";

const PREFIX = "hone:block-draft:";
export const MAX_STORED_BLOCK_DRAFT_CHARS = 100_000;

const MACHINE_KINDS = ["none", "legacy", "native"] as const;
export type BlockMachineKind = (typeof MACHINE_KINDS)[number];

export type BlockDraftKey = { scope: string; clientId: string; sessionId: string; blockId: string | null };
export type StoredBlockDraft = { base: string[]; savedAt: string; machineKind: BlockMachineKind; fields: BlockSetupDraft };

// Security: only the signed-in practitioner and studio may read or write; sign-out leaves no scope.
let activeScope: string | null = null;

const storageKey = (k: BlockDraftKey) => `${PREFIX}${k.scope}|${k.clientId}|${k.sessionId}|${k.blockId ?? "new"}`;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function removeKeys(match: (key: string) => boolean): void {
  const s = store();
  if (!s) return;
  try {
    for (const key of Object.keys(s)) if (key.startsWith(PREFIX) && match(key)) s.removeItem(key);
  } catch {
  }
}

export function enterBlockDraftScope(scope: string): void {
  activeScope = scope;
  removeKeys((key) => !key.startsWith(`${PREFIX}${scope}|`));
}

export function endBlockDrafts(): void {
  activeScope = null;
  removeKeys(() => true);
}

export function clearBlockDraft(key: BlockDraftKey): void {
  try {
    store()?.removeItem(storageKey(key));
  } catch {
  }
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isAreas = (v: unknown): v is BlockArea[] =>
  Array.isArray(v) && v.every((a) => typeof a === "object" && a !== null && typeof a.area === "string" && isLaterality(a.laterality));

function parseFields(input: unknown): BlockSetupDraft | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const from = input as Record<string, unknown>;
  const out: Record<string, unknown> = { ...EMPTY_BLOCK_SETUP_DRAFT };
  for (const [name, empty] of Object.entries(EMPTY_BLOCK_SETUP_DRAFT)) {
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
  return out as BlockSetupDraft;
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
  const { base, savedAt, machineKind, fields } = parsed as Record<string, unknown>;
  if (!isStrings(base) || typeof savedAt !== "string" || Number.isNaN(Date.parse(savedAt))) return null;
  const kind = MACHINE_KINDS.find((k) => k === machineKind);
  const draft = parseFields(fields);
  return kind && draft ? { base, savedAt, machineKind: kind, fields: draft } : null;
}

export function readBlockDraft(key: BlockDraftKey): StoredBlockDraft | null {
  if (activeScope !== key.scope) return null;
  let raw: string | null = null;
  try {
    raw = store()?.getItem(storageKey(key)) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  const stored = parseStored(raw);
  if (!stored) clearBlockDraft(key);
  return stored;
}

export function writeBlockDraft(key: BlockDraftKey, value: StoredBlockDraft): boolean {
  if (activeScope !== key.scope) return false;
  const raw = JSON.stringify(value);
  try {
    if (raw.length > MAX_STORED_BLOCK_DRAFT_CHARS) throw new Error("too_large");
    const s = store();
    if (!s) return false;
    s.setItem(storageKey(key), raw);
    return true;
  } catch {
    // Constraint: an older copy must not be offered later as if it were the latest text.
    clearBlockDraft(key);
    return false;
  }
}

export type SavedArea = { version: string; fields: BlockSetupDraft };

export function draftStillCurrent(stored: Pick<StoredBlockDraft, "base">, saved: readonly Pick<SavedArea, "version">[]): boolean {
  return saved.every((s) => stored.base.includes(s.version));
}

// Constraint: the server derives the first three from areas and observations; the last two compare unordered.
const COMPARED_APART = new Set<string>(["primaryArea", "side", "reactionType", "observationChips", "areas"]);
const plain = (v: unknown): string => {
  const s = String(v ?? "").trim();
  return s !== "" && Number.isFinite(Number(s)) ? String(Number(s)) : s;
};
const unordered = (list: readonly string[]): string => [...list].sort().join("|");

export function draftMatchesSaved(draft: BlockSetupDraft, saved: BlockSetupDraft): boolean {
  return (Object.keys(draft) as (keyof BlockSetupDraft)[]).every((k) => COMPARED_APART.has(k) || plain(draft[k]) === plain(saved[k]))
    && unordered(draft.observationChips) === unordered(saved.observationChips)
    && unordered(draft.areas.map((a) => `${a.area.trim()}:${a.laterality}`)) === unordered(saved.areas.map((a) => `${a.area.trim()}:${a.laterality}`));
}

export function readUnsavedBlockDraft(key: BlockDraftKey, saved: readonly SavedArea[]): StoredBlockDraft | null {
  const stored = readBlockDraft(key);
  if (!stored) return null;
  const alreadySaved = saved.some((s) => !stored.base.includes(s.version) && draftMatchesSaved(stored.fields, s.fields));
  if (alreadySaved) clearBlockDraft(key);
  return alreadySaved ? null : stored;
}
