"use client";

import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type VisitDraftReport = {
  /** The machine selected on this form, e.g. "Apilus xCell Pur · 27.12 MHz", or null when none is. */
  machine: string | null;
  draftAreas: string[];
  unsaved: boolean;
  attention: boolean;
  /**
   * An opaque token that changes whenever the practitioner EDITS this form (any change to what the form holds, even one that leaves the summary
   * values the same). It orders the forms by recency; it is never shown.
   */
  activity?: string;
};

type Kept = VisitDraftReport & { seq: number };

export type VisitDraftSummary = {
  machine: string | null;
  draftAreas: string[];
  unsaved: boolean;
  attention: boolean;
};

export type MachineContextArgs = { clientId: string; sessionId: string; blockId: string };
type Api = {
  report: (id: string, r: VisitDraftReport | null) => void;
  summary: VisitDraftSummary;
  machineCtx: MachineSetupContext | null;
  ensureMachineCtx: (args: MachineContextArgs) => void;
};
const Ctx = createContext<Api | null>(null);

export function visitMachineLine(label: string | null, frequency: string | null | undefined): string | null {
  if (!label) return null;
  const f = (frequency ?? "").trim();
  return f ? `${label} · ${f}` : label;
}

export const EMPTY_VISIT_DRAFT: VisitDraftSummary = { machine: null, draftAreas: [], unsaved: false, attention: false };

export function summarizeReports(reports: Record<string, VisitDraftReport & { seq?: number }>): VisitDraftSummary {
  const list = Object.keys(reports)
    .sort((a, b) => (reports[b].seq ?? 0) - (reports[a].seq ?? 0) || (a < b ? -1 : 1))
    .map((k) => reports[k]);
  const areas: string[] = [];
  for (const r of list) for (const a of r.draftAreas) if (!areas.includes(a)) areas.push(a);
  return {
    machine: list.find((r) => r.machine)?.machine ?? null,
    draftAreas: areas,
    unsaved: list.some((r) => r.unsaved),
    attention: list.some((r) => r.attention),
  };
}

export function ChartingVisitDraftProvider({ children }: { children: ReactNode }) {
  const [reports, setReports] = useState<Record<string, Kept>>({});
  const seqRef = useRef(0);
  const report = useCallback((id: string, r: VisitDraftReport | null) => {
    setReports((prev) => {
      if (r === null) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      const old = prev[id];
      if (old && old.machine === r.machine && old.unsaved === r.unsaved && old.attention === r.attention && old.activity === r.activity && old.draftAreas.join("\u0001") === r.draftAreas.join("\u0001")) return prev;
      const seq = old && old.activity === r.activity ? old.seq : ++seqRef.current;
      return { ...prev, [id]: { ...r, seq } };
    });
  }, []);
  const summary = useMemo(() => summarizeReports(reports), [reports]);
  const [machineCtx, setMachineCtx] = useState<MachineSetupContext | null>(null);
  const inflight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const ensureMachineCtx = useCallback((args: MachineContextArgs) => {
    if (inflight.current) return;
    inflight.current = true;
    void (async () => {
      try {
        const mod = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions");
        const loaded = await mod.loadMachineSetupContext({ clientId: args.clientId, sessionId: args.sessionId, blockId: args.blockId });
        if (alive.current) setMachineCtx(loaded);
      } catch {
        inflight.current = false;
      }
    })();
  }, []);
  const api = useMemo(() => ({ report, summary, machineCtx, ensureMachineCtx }), [report, summary, machineCtx, ensureMachineCtx]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useReportVisitDraft(id: string, r: VisitDraftReport) {
  const api = useContext(Ctx);
  const report = api?.report;
  const key = JSON.stringify(r);
  useEffect(() => {
    report?.(id, JSON.parse(key) as VisitDraftReport);
  }, [report, id, key]);
  useEffect(() => () => report?.(id, null), [report, id]);
}

export function useVisitDraftSummary(): VisitDraftSummary {
  return useContext(Ctx)?.summary ?? EMPTY_VISIT_DRAFT;
}

export function useVisitMachineContext(args: MachineContextArgs | null): MachineSetupContext | null {
  const api = useContext(Ctx);
  const ensure = api?.ensureMachineCtx;
  const key = args ? `${args.clientId}|${args.sessionId}|${args.blockId}` : null;
  useEffect(() => {
    if (ensure && key !== null) {
      const [clientId, sessionId, blockId] = key.split("|");
      ensure({ clientId, sessionId, blockId });
    }
  }, [ensure, key]);
  return api?.machineCtx ?? null;
}
