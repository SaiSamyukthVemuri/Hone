"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { SuccessCheck } from "@/components/ui/success-check";

export type SaveOutcome =
  | { status: "saved" }
  | { status: "nothing" }
  | { status: "held"; message: string }
  | { status: "unknown" }
  | { status: "failed"; message: string };

export type SectionSaver = () => Promise<SaveOutcome>;
export type SectionResult = { id: string; label: string; outcome: SaveOutcome };

type Entry = { label: string; el: RefObject<HTMLElement | null>; saver: RefObject<SectionSaver> };
type Api = {
  register: (id: string, e: Entry) => () => void;
  saveVisit: () => Promise<SectionResult[] | null>;
  running: boolean;
  results: SectionResult[] | null;
  hasSections: boolean;
};
const Ctx = createContext<Api | null>(null);
const RegistrationContext = createContext<Api["register"] | null>(null);

export function ChartingVisitSaveProvider({ children }: { children: ReactNode }) {
  const entries = useRef(new Map<string, Entry>());
  const runningRef = useRef(false);
  const alive = useRef(true);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<SectionResult[] | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const register = useCallback((id: string, e: Entry) => {
    entries.current.set(id, e);
    setCount(entries.current.size);
    return () => {
      if (entries.current.get(id) === e) entries.current.delete(id);
      setCount(entries.current.size);
    };
  }, []);
  const saveVisit = useCallback(async (): Promise<SectionResult[] | null> => {
    if (runningRef.current) return null;
    runningRef.current = true;
    setRunning(true);
    setResults([]);
    const order = [...entries.current.entries()]
      .sort(([, a], [, b]) => {
        const x = a.el.current;
        const y = b.el.current;
        if (!x || !y) return 0;
        return x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
      })
      .map(([id, e]) => ({ id, label: e.label }));
    const done: SectionResult[] = [];
    try {
      for (const { id, label } of order) {
        const live = entries.current.get(id);
        let outcome: SaveOutcome;
        if (!live) outcome = { status: "nothing" };
        else {
          try {
            outcome = await live.saver.current();
          } catch {
            outcome = { status: "unknown" };
          }
        }
        done.push({ id, label, outcome });
        if (alive.current) setResults([...done]);
      }
    } finally {
      runningRef.current = false;
      if (alive.current) setRunning(false);
    }
    return done;
  }, []);
  const api = useMemo(() => ({ register, saveVisit, running, results, hasSections: count > 0 }), [register, saveVisit, running, results, count]);
  return (
    <RegistrationContext.Provider value={register}>
      <Ctx.Provider value={api}>{children}</Ctx.Provider>
    </RegistrationContext.Provider>
  );
}

export function useRegisterVisitSaver(id: string, label: string, el: RefObject<HTMLElement | null>, saver: SectionSaver) {
  const register = useContext(RegistrationContext);
  const saverRef = useRef(saver);
  useEffect(() => {
    saverRef.current = saver;
  });
  useEffect(() => {
    if (!register) return;
    return register(id, { label, el, saver: saverRef });
  }, [register, id, label, el]);
}

export function useVisitSave() {
  return useContext(Ctx);
}

const STATUS_TEXT: Record<SaveOutcome["status"], string> = {
  saved: "Saved",
  nothing: "Nothing entered",
  held: "Not saved",
  failed: "Not saved",
  unknown: "Result unknown. Check the section",
};

const STATUS_TONE: Record<SaveOutcome["status"], string> = {
  saved: "text-success-fg",
  nothing: "text-fg-muted",
  held: "text-danger-fg",
  failed: "text-danger-fg",
  unknown: "text-warning-fg",
};

function ResultLine({ result: r }: { result: SectionResult }) {
  const status = r.outcome.status;
  return (
    <li data-testid={`visit-save-result-${r.id}`} data-status={status}>
      <span className="font-medium">{r.label}:</span>{" "}
      <span className={STATUS_TONE[status]}>
        {STATUS_TEXT[status]}
        {status === "held" || status === "failed" ? ". See the message on that section." : ""}
      </span>
      {status === "saved" ? <SuccessCheck className="ml-1 align-text-bottom" /> : null}
    </li>
  );
}

export function VisitSaveControl({ compact = false }: { compact?: boolean } = {}) {
  const api = useContext(Ctx);
  if (!api || !api.hasSections) return null;
  if (compact) {
    return (
      <div className="relative" data-testid="visit-save">
        <button
          type="button"
          onClick={() => void api.saveVisit()}
          disabled={api.running}
          data-testid="visit-save-button"
          title="Saves each open section in turn. It does not finish the appointment."
          className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium disabled:opacity-50"
        >
          {api.running ? "Saving…" : "Save visit"}
        </button>
        {api.results && api.results.length > 0 && (
          <ul className="absolute bottom-full right-0 mb-2 flex w-72 flex-col gap-1 rounded-xl border border-line bg-surface p-3 text-xs shadow-lg" data-testid="visit-save-results" role="status">
            {api.results.map((r) => (
              <ResultLine key={r.id} result={r} />
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="visit-save">
      <button
        type="button"
        onClick={() => void api.saveVisit()}
        disabled={api.running}
        data-testid="visit-save-button"
        className="rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
      >
        {api.running ? "Saving…" : "Save visit"}
      </button>
      <p className="text-xs text-neutral-500">Saves each section below in turn and shows each result. It does not finish the appointment.</p>
      {api.results && api.results.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" data-testid="visit-save-results" role="status">
          {api.results.map((r) => (
            <ResultLine key={r.id} result={r} />
          ))}
        </ul>
      )}
    </div>
  );
}
