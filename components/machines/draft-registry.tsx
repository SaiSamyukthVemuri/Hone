"use client";

import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

export type DraftFlags = { draft: boolean; unresolved: boolean };
export type DraftRegistryApi = {
  report: (id: string, flags: DraftFlags) => void;
  remove: (id: string) => void;
};
export type DraftRegistryView = { anyDraft: boolean; anyUnresolved: boolean };

const ApiContext = createContext<DraftRegistryApi | null>(null);
const ViewContext = createContext<DraftRegistryView>({ anyDraft: false, anyUnresolved: false });

type Entries = Readonly<Record<string, DraftFlags>>;

export function useDraftRegistryState(): { api: DraftRegistryApi; view: DraftRegistryView } {
  const [entries, setEntries] = useState<Entries>({});
  const report = useCallback((id: string, flags: DraftFlags) => {
    setEntries((prev) => {
      const cur = prev[id];
      if (cur && cur.draft === flags.draft && cur.unresolved === flags.unresolved) return prev;
      return { ...prev, [id]: { draft: flags.draft, unresolved: flags.unresolved } };
    });
  }, []);
  const remove = useCallback((id: string) => {
    setEntries((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);
  const api = useMemo<DraftRegistryApi>(() => ({ report, remove }), [report, remove]);
  const values = Object.values(entries);
  const anyDraft = values.some((f) => f.draft);
  const anyUnresolved = values.some((f) => f.unresolved);
  const view = useMemo(() => ({ anyDraft, anyUnresolved }), [anyDraft, anyUnresolved]);
  return { api, view };
}

export function DraftRegistryProvider({
  api,
  view,
  children,
}: {
  api: DraftRegistryApi;
  view: DraftRegistryView;
  children?: ReactNode;
}) {
  return (
    <ApiContext.Provider value={api}>
      <ViewContext.Provider value={view}>{children}</ViewContext.Provider>
    </ApiContext.Provider>
  );
}

export function LocalDraftRegistry({ children }: { children: ReactNode }) {
  const { api, view } = useDraftRegistryState();
  return (
    <DraftRegistryProvider api={api} view={view}>
      {children}
    </DraftRegistryProvider>
  );
}

export function useHasDraftRegistry(): boolean {
  return useContext(ApiContext) !== null;
}

export function useDraftView(): DraftRegistryView {
  return useContext(ViewContext);
}

export function useReportDraft(flags: DraftFlags, apiOverride?: DraftRegistryApi): void {
  const fromContext = useContext(ApiContext);
  const api = apiOverride ?? fromContext;
  const id = useId();
  if (!api && process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test") {
    console.error("useReportDraft ran with no DraftRegistryProvider above it: its draft and hold are NOT being tracked (draft-registry.tsx).");
  }
  const { draft, unresolved } = flags;
  useLayoutEffect(() => {
    api?.report(id, { draft, unresolved });
  }, [api, id, draft, unresolved]);
  useLayoutEffect(() => {
    return () => api?.remove(id);
    // Unmount only: the owner's id is fixed for its life, and the api is stable. A dependency here would remove on a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
