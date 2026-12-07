import { DraftSaver, type DraftState } from "./draft-saver";
import type { NoteDraftFields, NoteDraftKey, NoteDraftSaveResult, StoredNoteDraft } from "./types";

export type DraftActions = {
  scope: string;
  save: (input: { key: NoteDraftKey; fields: NoteDraftFields; expectedRevision: number; writer: string; scope: string; generation: string }) => Promise<NoteDraftSaveResult>;
  discard: (key: NoteDraftKey, scope: string, generation: string) => Promise<{ ok: boolean }>;
};

export type DraftEntry = {
  key: NoteDraftKey;
  saver: DraftSaver;
  writer: string;
  scope: string;
  actions: DraftActions;
  busy: boolean;
  busyListeners: Set<() => void>;
  discardRun: Promise<boolean> | null;
};

export function setEntryBusy(entry: DraftEntry, busy: boolean): void {
  if (entry.busy === busy) return;
  entry.busy = busy;
  for (const l of [...entry.busyListeners]) l();
}

const inBrowser = () => typeof window !== "undefined";
const entries = new Map<string, DraftEntry>();
let currentScope: string | null = null;
let unloadGuardInstalled = false;

function installUnloadGuard(): void {
  if (unloadGuardInstalled || !inBrowser()) return;
  unloadGuardInstalled = true;
  window.addEventListener("beforeunload", (e) => {
    for (const entry of entries.values()) {
      if (entry.saver.hasUnsavedWork()) {
        e.preventDefault();
        e.returnValue = "";
        return;
      }
    }
  });
}
const idOf = (k: NoteDraftKey) => `${currentScope}|${k.clientId}|${k.kind}|${k.target}`;

function enterScope(scope: string): void {
  if (currentScope !== null && currentScope !== scope) endIdentity();
  currentScope = scope;
}

function createEntry(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions): DraftEntry {
  const entry: DraftEntry = { key, writer: crypto.randomUUID(), scope: actions.scope, actions, saver: undefined as unknown as DraftSaver, busy: false, busyListeners: new Set(), discardRun: null };
  entry.saver = new DraftSaver({
    initialRevision: restored?.revision ?? 0,
    generation: restored?.generation,
    onState: () => undefined,
    send: (fields, expectedRevision, generation) =>
      entry.actions.save({ key, fields, expectedRevision, writer: entry.writer, scope: entry.scope, generation }),
  });
  if (restored) entry.saver.adopt(restored.fields);
  return entry;
}

export function entryFor(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions): DraftEntry {
  if (!inBrowser()) {
    const inert = createEntry(key, restored, actions);
    inert.saver.dispose();
    return inert;
  }
  enterScope(actions.scope);
  installUnloadGuard();
  let entry = entries.get(idOf(key));
  if (!entry) {
    entry = createEntry(key, restored, actions);
    entries.set(idOf(key), entry);
  }
  entry.actions = actions;
  return entry;
}

export function acquireEntry(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions, onState: (s: DraftState) => void): DraftEntry {
  const entry = entryFor(key, restored, actions);
  if (inBrowser()) entry.saver.setListener(onState);
  return entry;
}

export function discardEntry(entry: DraftEntry, onPhase?: (discarding: boolean) => void): Promise<boolean> {
  if (entry.discardRun) return entry.discardRun;
  const run = (async (): Promise<boolean> => {
    onPhase?.(true);
    setEntryBusy(entry, true);
    try {
      await entry.saver.quiesce();
      let ok = false;
      try {
        ok = (await entry.actions.discard(entry.key, entry.scope, entry.saver.currentGeneration())).ok;
      } catch {
        ok = false;
      }
      if (ok) {
        entry.saver.settle();
        publishDiscarded(entry.scope, entry.key);
        return true;
      }
      entry.saver.resume();
      return false;
    } finally {
      onPhase?.(false);
      setEntryBusy(entry, false);
    }
  })();
  entry.discardRun = run;
  void run.finally(() => {
    if (entry.discardRun === run) entry.discardRun = null;
  });
  return run;
}

export function discardKey(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions): Promise<boolean> {
  return discardEntry(entryFor(key, restored, actions));
}

export type SavedNote = { key: NoteDraftKey; note: unknown; authorName: string | null };
const savedListeners = new Map<string, Set<(e: SavedNote) => void>>();
const savedId = (scope: string, clientId: string, kind: string) => `${scope}|${clientId}|${kind}`;
export function subscribeSaved(scope: string, clientId: string, kind: string, fn: (e: SavedNote) => void): () => void {
  const id = savedId(scope, clientId, kind);
  let set = savedListeners.get(id);
  if (!set) savedListeners.set(id, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0 && savedListeners.get(id) === set) savedListeners.delete(id);
  };
}
const discardedListeners = new Map<string, Set<(key: NoteDraftKey) => void>>();
export function subscribeDiscarded(scope: string, clientId: string, kind: string, fn: (key: NoteDraftKey) => void): () => void {
  const id = savedId(scope, clientId, kind);
  let set = discardedListeners.get(id);
  if (!set) discardedListeners.set(id, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0 && discardedListeners.get(id) === set) discardedListeners.delete(id);
  };
}
function publishDiscarded(scope: string, key: NoteDraftKey): void {
  const set = discardedListeners.get(savedId(scope, key.clientId, key.kind));
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(key);
    } catch {
      /* a broken view must not stop the others resetting */
    }
  }
}

export function publishSaved(scope: string, e: SavedNote): number {
  const set = savedListeners.get(savedId(scope, e.key.clientId, e.key.kind));
  if (!set) return 0;
  for (const fn of [...set]) {
    try {
      fn(e);
    } catch {
      /* a listener that throws is that card's problem; the Save itself already succeeded */
    }
  }
  return set.size;
}

function peekEntry(key: NoteDraftKey, scope: string): DraftEntry | undefined {
  if (!inBrowser()) return undefined;
  enterScope(scope);
  return entries.get(idOf(key));
}

export function latestDraft(key: NoteDraftKey, fromServer: StoredNoteDraft | null, scope: string): { fields: NoteDraftFields; revision: number; savedAt: string | null; unsaved: boolean } | null {
  const server = fromServer ? { fields: fromServer.fields, revision: fromServer.revision, savedAt: fromServer.savedAt as string | null, unsaved: false } : null;
  const entry = peekEntry(key, scope);
  if (!entry) return server;
  const unsaved = entry.saver.unsavedWork();
  if (unsaved) return { fields: unsaved.fields, revision: unsaved.revision, savedAt: null, unsaved: true };
  const latest = entry.saver.latestFields();
  if (!latest) return null;
  return { fields: latest, revision: entry.saver.currentRevision(), savedAt: entry.saver.snapshot().savedAt ?? server?.savedAt ?? null, unsaved: false };
}

export function settleKey(key: NoteDraftKey, scope: string): void {
  peekEntry(key, scope)?.saver.settle();
}

export function endIdentity(): void {
  for (const e of entries.values()) e.saver.dispose();
  entries.clear();
  currentScope = null;
}

export const resetDraftRegistry = endIdentity;
