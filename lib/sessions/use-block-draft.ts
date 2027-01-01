"use client";

import { useEffect, useRef, useState } from "react";
import type { OpenReadings } from "@/components/machines/kept-readings";
import { enterBlockDraftScope } from "@/lib/sessions/block-draft-scope";
import type { BlockDraft } from "@/lib/sessions/block-draft";
import {
  clearBlockDraft,
  markUnconfirmedCreate,
  readUnsavedBlockDraft,
  writeBlockDraft,
  type BlockDraftKey,
  type BlockMachineKind,
  type SavedArea,
  type StoredBlockDraft,
} from "@/lib/sessions/block-draft-store";

export function useOpenForKeptDraft(key: BlockDraftKey | null, saved: readonly SavedArea[], onKept: () => void): void {
  const keyJson = key ? JSON.stringify(key) : null;
  const latest = useRef({ saved, onKept });
  latest.current = { saved, onKept };
  useEffect(() => {
    if (keyJson === null) return;
    const k = JSON.parse(keyJson) as BlockDraftKey;
    enterBlockDraftScope(k.scope);
    if (readUnsavedBlockDraft(k, latest.current.saved)) latest.current.onKept();
  }, [keyJson]);
}

export function useBlockDraft({ key, saved, base, fields, machineKind, typed, readings }: {
  key: BlockDraftKey | null;
  saved: readonly SavedArea[];
  base: readonly string[];
  fields: BlockDraft;
  machineKind: BlockMachineKind;
  typed: boolean;
  readings: OpenReadings | null;
}) {
  const dirty = typed || Boolean(readings?.edited);
  const [offer, setOffer] = useState<StoredBlockDraft | null | undefined>(undefined);
  const finished = useRef(false);
  const written = useRef<StoredBlockDraft | null>(null);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const keyJson = key ? JSON.stringify(key) : null;
  useEffect(() => {
    finished.current = false;
    if (keyJson === null) {
      setOffer(null);
      return;
    }
    const k = JSON.parse(keyJson) as BlockDraftKey;
    enterBlockDraftScope(k.scope);
    setOffer(readUnsavedBlockDraft(k, savedRef.current));
  }, [keyJson]);

  const current = JSON.stringify({ base, machineKind, fields, noteFormat: "literal", ...(readings ? { readings: readings.readings, readingsOnly: !typed } : {}) });
  useEffect(() => {
    // Constraint: an offered draft stays as it was until the practitioner restores or discards it.
    written.current = null;
    if (keyJson === null || offer !== null || finished.current) return;
    const k = JSON.parse(keyJson) as BlockDraftKey;
    if (dirty) {
      const value = { ...(JSON.parse(current) as Omit<StoredBlockDraft, "savedAt">), savedAt: new Date().toISOString() };
      if (writeBlockDraft(k, value)) written.current = value;
    } else clearBlockDraft(k);
  }, [keyJson, offer, dirty, current]);

  return {
    offer: offer ?? null,
    isKept: () => written.current !== null,
    captureCreateDraft: () => {
      const submitted = written.current;
      if (!key || !submitted || finished.current) return null;
      return () => markUnconfirmedCreate(key, submitted);
    },
    settleOffer: () => setOffer(null),
    finish: () => {
      // Constraint: a form closed before its kept draft was read, or with it undecided, leaves it stored.
      if (!key || offer !== null) return;
      finished.current = true;
      clearBlockDraft(key);
    },
  };
}
