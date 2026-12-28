"use client";

import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type VisitDraftReport = {
  machine: string | null;
  draftAreas: string[];
  unsaved: boolean;
  attention: boolean;
  activity?: string;
};

type Kept = VisitDraftReport & { seq: number };

export const NEXT_VISIT_NOTE_DRAFT = "next-visit-note";

export type VisitDraftSummary = {
  machine: string | null;
  draftAreas: string[];
  unsaved: boolean;
  unsavedTreatment: boolean;
  attention: boolean;
};

export type MachineContextArgs = { clientId: string; sessionId: string; blockId: string };
type Report = (id: string, r: VisitDraftReport | null) => void;
const ReportContext = createContext<Report | null>(null);
const SummaryContext = createContext<VisitDraftSummary | null>(null);
type MachineApi = {
  machineCtx: MachineSetupContext | null;
  ensureMachineCtx: (args: MachineContextArgs) => void;
};
const MachineContext = createContext<MachineApi | null>(null);

export function visitMachineLine(label: string | null, frequency: string | null | undefined): string | null {
  if (!label) return null;
  const f = (frequency ?? "").trim();
  return f ? `${label} ${f}` : label;
}

export const EMPTY_VISIT_DRAFT: VisitDraftSummary = { machine: null, draftAreas: [], unsaved: false, unsavedTreatment: false, attention: false };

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
    unsavedTreatment: Object.keys(reports).some((id) => id !== NEXT_VISIT_NOTE_DRAFT && reports[id].unsaved),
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
  const machine = useMemo(() => ({ machineCtx, ensureMachineCtx }), [machineCtx, ensureMachineCtx]);
  return (
    <ReportContext.Provider value={report}>
      <MachineContext.Provider value={machine}>
        <SummaryContext.Provider value={summary}>{children}</SummaryContext.Provider>
      </MachineContext.Provider>
    </ReportContext.Provider>
  );
}

export function useReportVisitDraft(id: string, r: VisitDraftReport) {
  const report = useContext(ReportContext);
  const key = JSON.stringify(r);
  useEffect(() => {
    report?.(id, JSON.parse(key) as VisitDraftReport);
  }, [report, id, key]);
  useEffect(() => () => report?.(id, null), [report, id]);
}

export function useVisitDraftSummary(): VisitDraftSummary {
  return useContext(SummaryContext) ?? EMPTY_VISIT_DRAFT;
}

export function useVisitMachineContext(args: MachineContextArgs | null): MachineSetupContext | null {
  const api = useContext(MachineContext);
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
