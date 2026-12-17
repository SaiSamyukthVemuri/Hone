"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { acquireEntry, discardEntry, publishSaved, setEntryBusy, subscribeDiscarded, type DraftActions, type DraftEntry } from "./draft-registry";
import type { DraftState } from "./draft-saver";
import type { NoteDraftFields, NoteDraftKey, StoredNoteDraft } from "./types";

const FLUSH_TIMEOUT_MS = 5000;

const IDLE: DraftState = { phase: "idle", savedAt: null, theirs: null };

export function useNoteDraft(key: NoteDraftKey, restored: StoredNoteDraft | null, actions: DraftActions, enabled = true, onDiscarded?: () => void) {
  const [state, setState] = useState<DraftState>(IDLE);
  const [discardFailed, setDiscardFailed] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const discardingRef = useRef(false);
  const [entry] = useState<DraftEntry | null>(() => (enabled ? acquireEntry(key, restored, actions, () => undefined) : null));
  if (entry) entry.actions = actions;
  const saver = entry?.saver ?? null;
  const onDiscardedRef = useRef(onDiscarded);
  onDiscardedRef.current = onDiscarded;
  useEffect(() => {
    if (!entry) return;
    return subscribeDiscarded(entry.scope, key.clientId, key.kind, (k) => {
      if (k.target === key.target) onDiscardedRef.current?.();
    });
  }, [entry, key.clientId, key.kind, key.target]);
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
    saver.setListener((s) => setState(s));
    setState(saver.snapshot());
    const unsaved = saver.unsavedWork();
    if (unsaved && saver.snapshot().phase === "idle") saver.change(unsaved.fields);
    const hide = () => {
      if (document.visibilityState === "hidden") void saver.flush();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", hide);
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
    latest: () => saver.latestFields(),
    generation: (): string | null => saver.currentGeneration(),
    settle: () => {
      saver.settle();
    },
    discard: async (): Promise<boolean> => {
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
    reportSaved: (note: unknown, authorName: string | null): number => publishSaved(entry.scope, { key, note, authorName }),
  };
}
