import { DraftSaver, type DraftState } from "./draft-saver";
import type { NoteDraftFields, NoteDraftKey, NoteDraftSaveResult, StoredNoteDraft } from "./types";

// One DraftSaver per draft key for the life of this browser tab (module state, never stored, gone on reload).
//
// THE ONE RULE (HON-130 design): a saver belongs to its registry ENTRY, and an entry lives exactly as long as its draft lifecycle (its generation)
// lives and the signed-in identity that created it stays the same. COMPONENTS NEVER CREATE, DISPOSE OR RESTART SAVERS: an editor attaches to an
// entry on mount and detaches on unmount, and detaching never ends anything. That single fact answers mount and unmount, a React Strict Mode
// replay (attach, detach, attach is a no-op), a section or client switch during an outage (the saver keeps the text and keeps retrying), and a
// remount (it re-attaches to the SAME saver and shows its newest text, not the page's older `drafts` prop).
//
// An entry ends only by: (a) its lifecycle ending (the real Save or Discard: the saver mints a NEW generation and the entry goes on
// as the next lifecycle), (b) the identity changing (endIdentity(): sign-out, or a different practitioner/studio seen on any read), (c) unload.
// Autosave OFF creates no entry and no saver at all; the server never renders through this module (browser only).
export type DraftActions = {
  /**
   * WHO this saver belongs to (practitioner id + studio id, from the server session). The registry holds clinical text and retries in the
   * background, so it is partitioned by identity: a different identity never sees, and never sends, another identity's text.
   */
  scope: string;
  save: (input: { key: NoteDraftKey; fields: NoteDraftFields; expectedRevision: number; writer: string; scope: string; generation: string }) => Promise<NoteDraftSaveResult>;
  discard: (key: NoteDraftKey, scope: string, generation: string) => Promise<{ ok: boolean }>;
};

export type DraftEntry = {
  key: NoteDraftKey;
  saver: DraftSaver;
  writer: string;
  /** The scope this saver was created under. Every send carries IT (never the page's current one), so a saver that outlives a sign-out cannot act as someone else. */
  scope: string;
  actions: DraftActions;
  /**
   * An operation of this key (the real Save, a Discard) is out. It lives on the ENTRY, not on a form, so an editor mounted for the key while the
   * operation is still out (a tab switch unmounts and remounts the card) reads it and stays read-only until it ends.
   */
  busy: boolean;
  busyListeners: Set<() => void>;
  /** The Discard in flight for this entry, shared by every caller (the editor and the older-note panel): a second caller gets THAT run's answer. */
  discardRun: Promise<boolean> | null;
};

/** Mark an operation of this entry started or ended, and tell every editor attached to it. */
export function setEntryBusy(entry: DraftEntry, busy: boolean): void {
  if (entry.busy === busy) return;
  entry.busy = busy;
  for (const l of [...entry.busyListeners]) l();
}

// BROWSER ONLY. Module state on the server is shared by every request of an instance, so the registry is never read or written while rendering on
// the server (a different practitioner's entry could otherwise be handed out): on the server acquireEntry returns an inert, unregistered entry.
const inBrowser = () => typeof window !== "undefined";
const entries = new Map<string, DraftEntry>();
let currentScope: string | null = null;
let unloadGuardInstalled = false;

/**
 * Closing or reloading the tab with unsent draft text asks first. It is owned by the REGISTRY, not by an editor, because a detached saver (the editor
 * was switched away while the server was unreachable) still holds text that exists nowhere else: the guard must live as long as any entry does.
 */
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

/** Any identity or studio change ends EVERY entry first: timers cleared, queued text dropped, no send can follow. */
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

/**
 * The entry for this key WITHOUT attaching a listener (get or create). An editor attaches with acquireEntry; the older-note panel, which owns no saver
 * state of its own, only needs the entry to read its generation and to run an operation on it. On the server it returns an inert, disposed entry.
 */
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

/**
 * The entry for this key: attach to the existing one, or create it (continuing from the server's stored draft, if any). On the server it returns
 * a private, DISPOSED entry that is never stored, so a render can never hand one practitioner's entry to another.
 */
export function acquireEntry(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions, onState: (s: DraftState) => void): DraftEntry {
  const entry = entryFor(key, restored, actions);
  if (inBrowser()) entry.saver.setListener(onState);
  return entry;
}

/**
 * End the stored draft of this entry. THE one Discard sequence (the editor and the older-note panel both run it): busy on the ENTRY for the whole
 * run, so an editor remounted meanwhile stays read-only; stop sending and wait for any request in flight; name the entry's CURRENT generation read
 * NOW (never a copy captured when a view rendered); on the server's confirmation settle, otherwise resume sending. TRUE only when confirmed.
 */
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
        // Every mounted view of this key resets, whichever mount started the Discard (a card remounted while it was out keeps the text otherwise).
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

/** Discard a draft that has no open editor (the older-note panel): through the key's entry, created from the page's copy when this tab holds none. */
export function discardKey(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions): Promise<boolean> {
  return discardEntry(entryFor(key, restored, actions));
}

// A real Save that finished is published per (scope, client, kind), so EVERY card mounted for that client and kind applies it once, whichever mount
// started the Save: a card remounted by a tab switch while the Save was out learns the result instead of unlocking with the submitted text.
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
/** A confirmed Discard is published the same way: every editor mounted for that exact key resets its fields. */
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

/** Deliver a finished Save to the cards subscribed for its client and kind. Returns how many received it (0 when no card is mounted). */
export function publishSaved(scope: string, e: SavedNote): number {
  const set = savedListeners.get(savedId(scope, e.key.clientId, e.key.kind));
  if (!set) return 0;
  // One broken card must not stop the others from getting the saved note: each call is isolated.
  for (const fn of [...set]) {
    try {
      fn(e);
    } catch {
      /* a listener that throws is that card's problem; the Save itself already succeeded */
    }
  }
  return set.size;
}

/** The live entry for this key under this identity, without creating one (a read; the identity is compared here too). */
function peekEntry(key: NoteDraftKey, scope: string): DraftEntry | undefined {
  if (!inBrowser()) return undefined;
  enterScope(scope);
  return entries.get(idOf(key));
}

/**
 * What a (re)opened editor should start from. IF AN ENTRY EXISTS IT IS THE ONLY ANSWER (its newest text, acknowledged or not; null when its
 * lifecycle ended and nothing was typed since); the page's `drafts` prop is used only when this tab holds no entry for the key.
 */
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

/**
 * The stored draft of this key was ended on the server (a confirmed Discard from the older-note panel): end the registry entry too, so the
 * retained text cannot come back through latestDraft and the unload guard stops counting it. A no-op when this tab holds no entry.
 */
export function settleKey(key: NoteDraftKey, scope: string): void {
  peekEntry(key, scope)?.saver.settle();
}

/**
 * End every entry: stop every timer and retry, discard queued text, make any response that is still on its way inert. Called by the SIGN-OUT
 * action before it asks the server to sign out, on an identity or studio change seen on any read, and by the tests. It is an EVENT, never a
 * component unmount: React replays effect cleanups in Strict Mode without remounting, which would dispose savers that are still in use.
 */
export function endIdentity(): void {
  for (const e of entries.values()) e.saver.dispose();
  entries.clear();
  currentScope = null;
}

/** Test and legacy name for endIdentity(). */
export const resetDraftRegistry = endIdentity;
