"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { acquireEntry, discardEntry, publishSaved, setEntryBusy, subscribeDiscarded, type DraftActions, type DraftEntry } from "./draft-registry";
import type { DraftState } from "./draft-saver";
import type { NoteDraftFields, NoteDraftKey, StoredNoteDraft } from "./types";

// Client hook: ATTACHES this editor to the key's registry entry (see draft-registry.ts). It never creates, disposes or restarts a saver.
// Unmounting DETACHES: a flush that fails (or conflicts, or is cleared) leaves the text held in the saver for the remount, and the failure is shown
// there. A React Strict Mode replay (mount, unmount, mount) is therefore a no-op. A flush is never treated as a save unless it says so.
const FLUSH_TIMEOUT_MS = 5000;

const IDLE: DraftState = { phase: "idle", savedAt: null, theirs: null };

/**
 * `enabled` false (autosave off for this studio or this page): NO entry and NO saver exist. The hook returns an inert API (state "idle", every
 * command a no-op) and never touches the registry, so a page without drafts cannot disturb another page's retained text.
 */
export function useNoteDraft(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions, enabled = true, onDiscarded?: () => void) {
  const [state, setState] = useState<DraftState>(IDLE);
  const [discardFailed, setDiscardFailed] = useState(false);
  /** True while a Discard is out: the editor is read-only and edits are ignored, so text typed now can neither be queued nor wiped by the settle. */
  const [discarding, setDiscarding] = useState(false);
  const discardingRef = useRef(false);
  const [entry] = useState<DraftEntry | null>(() => (enabled ? acquireEntry(key, restored, actions, () => undefined) : null));
  if (entry) entry.actions = actions;
  const saver = entry?.saver ?? null;
  // A Discard of THIS key that the server confirmed, started by any mount (this editor, an earlier mount, the older-note panel): the view resets its fields.
  const onDiscardedRef = useRef(onDiscarded);
  onDiscardedRef.current = onDiscarded;
  useEffect(() => {
    if (!entry) return;
    return subscribeDiscarded(entry.scope, key.clientId, key.kind, (k) => {
      if (k.target === key.target) onDiscardedRef.current?.();
    });
  }, [entry, key.clientId, key.kind, key.target]);
  // The entry's own busy flag: an operation started by an earlier mount of this key's editor is still out (see DraftEntry.busy).
  const [opBusy, setOpBusy] = useState(entry?.busy ?? false);
  useEffect(() => {
    if (!entry) return;
    const sync = () => setOpBusy(entry.busy);
    entry.busyListeners.add(sync);
    sync();
    return () => {
      entry.busyListeners.delete(sync);
    };
  }, [entry]);

  useEffect(() => {
    if (!entry || !saver) return;
    // (Re)attach: take over state updates and show the saver's real state (a held failure is visible again, not forgotten).
    saver.setListener((s) => setState(s));
    setState(saver.snapshot());
    const unsaved = saver.unsavedWork();
    if (unsaved && saver.snapshot().phase === "idle") saver.change(unsaved.fields); // text held by a detached saver goes out again
    const hide = () => {
      if (document.visibilityState === "hidden") void saver.flush();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", hide);
      // Detach and try to save what is pending, bounded by a timeout. Whatever is still unsaved after that STAYS in the saver (and keeps
      // retrying quietly); the remount re-attaches to it. Nothing is disposed.
      saver.setListener(() => undefined);
      void Promise.race([saver.flush(), new Promise<boolean>((r) => setTimeout(() => r(false), FLUSH_TIMEOUT_MS))]);
    };
  }, [saver, entry]);

  const change = useCallback(
    (fields: NoteDraftFields) => {
      if (discardingRef.current) return;
      saver?.change(fields);
    },
    [saver],
  );

  if (!entry || !saver) {
    return {
      state: IDLE,
      discardFailed: false,
      discarding: false,
      opBusy: false,
      beginOp: () => undefined,
      endOp: () => undefined,
      change,
      flush: async () => true,
      retry: () => undefined,
      keepMine: () => undefined,
      keepAsNew: () => undefined,
      useTheirs: () => null as NoteDraftFields | null,
      latest: () => null as NoteDraftFields | null,
      /** The draft generation the real Save must name; null when autosave is off. */
      generation: () => null as string | null,
      settle: () => undefined,
      discard: async () => true,
      reportSaved: () => 0,
    };
  }

  return {
    state,
    discardFailed,
    discarding,
    opBusy,
    beginOp: () => setEntryBusy(entry, true),
    endOp: () => setEntryBusy(entry, false),
    change,
    flush: () => saver.flush(),
    retry: () => saver.retry(),
    keepMine: () => saver.keepMine(),
    keepAsNew: () => saver.keepAsNew(),
    useTheirs: () => saver.useTheirs(),
    /** The newest text of this key (acknowledged or not). */
    latest: () => saver.latestFields(),
    /** The draft generation the real Save must name, so the SAME transaction ends exactly this draft. */
    generation: (): string | null => saver.currentGeneration(),
    /** The real record was saved (its transaction already ended the draft): stop sending; the next typing is a NEW lifecycle. */
    settle: () => {
      saver.settle();
    },
    /**
     * End the stored draft. Stops sending first and waits for any request in flight, so a late save cannot recreate the draft. TRUE only when
     * the server confirmed; on failure the queued text is kept and sending resumes, and `discardFailed` says so.
     */
    discard: async (): Promise<boolean> => {
      // The sequence lives on the ENTRY (discardEntry), shared with the older-note panel; a second Discard gets the running one's answer.
      discardingRef.current = true;
      try {
        const ok = await discardEntry(entry, (d) => {
          discardingRef.current = d;
          setDiscarding(d);
        });
        setDiscardFailed(!ok);
        return ok;
      } finally {
        discardingRef.current = false;
        setDiscarding(false);
      }
    },
    /** The real Save returned its verified note: publish it so EVERY card mounted for this client and kind applies it (this one, or a replacement mounted meanwhile). */
    reportSaved: (note: unknown, authorName: string | null): number => publishSaved(entry.scope, { key, note, authorName }),
  };
}
