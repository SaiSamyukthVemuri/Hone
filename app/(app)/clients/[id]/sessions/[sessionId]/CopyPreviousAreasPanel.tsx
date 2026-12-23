"use client";

import { useRef, useState, useTransition } from "react";
import { useChartingView } from "@/components/charting-view-context";
import { useRouter } from "next/navigation";
import styles from "./workspace.module.css";
import {
  buildCopyDrafts,
  draftToCopyInput,
  type CopyAreaDraft,
} from "@/lib/sessions/whole-session-copy";
import { fastChartUrl, landingBlockId } from "@/lib/sessions/fast-chart-start";
import { CopyDraftCard } from "@/components/copy-draft-card";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  getWholeSessionCopySourceAction,
  commitWholeSessionCopyAction,
} from "./whole-session-copy-actions";

function hasVisitDate(iso: string | null | undefined): boolean {
  return typeof iso === "string" && !Number.isNaN(Date.parse(iso));
}

function VisitDate({ iso }: { iso: string | null }) {
  return <FormattedDateTime iso={iso ?? ""} format="date" />;
}

type Phase = "idle" | "preview";

const NOTHING_TO_COPY = "There's nothing from a previous visit to copy here.";
const NO_AREAS = "Last session has no areas to copy.";

const AMBIGUOUS_MESSAGE =
  "We couldn't confirm whether the setup was added. Try again to check safely.";

type LoadedSource =
  | {
      ok: true;
      drafts: CopyAreaDraft[];
      sourceSessionId: string;
      sourceFingerprint: string;
      sourceStartedAt: string | null;
    }
  | { ok: false; error: string };

type RetryEnvelope = {
  drafts: CopyAreaDraft[];
  sourceSessionId: string;
  sourceFingerprint: string;
  idempotencyKey: string;
};

type CommitOutcome =
  | { kind: "committed"; createdBlockIds: string[]; idempotentReplay: boolean }
  | { kind: "failed"; error: string }
  | { kind: "unknown" };

export function CopyPreviousAreasPanel({
  clientId,
  sessionId,
  sourceStartedAt: knownSourceStartedAt = null,
}: {
  clientId: string;
  sessionId: string;
  sourceStartedAt?: string | null;
}) {
  const router = useRouter();
  const isNewView = useChartingView() === "new";
  const [phase, setPhase] = useState<Phase>("idle");
  const [drafts, setDrafts] = useState<CopyAreaDraft[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [sourceSessionId, setSourceSessionId] = useState<string | null>(null);
  const [sourceFingerprint, setSourceFingerprint] = useState<string | null>(null);
  const [sourceStartedAt, setSourceStartedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState(false);
  const [loading, startLoad] = useTransition();
  const [committing, startCommit] = useTransition();
  const [fastStarting, startFast] = useTransition();

  const fastInFlightRef = useRef(false);

  const pendingRetryRef = useRef<RetryEnvelope | null>(null);

  async function loadSource(): Promise<LoadedSource> {
    const res = await getWholeSessionCopySourceAction({ clientId, sessionId });
    if (!res.ok) return { ok: false, error: res.error };
    if (!res.eligible || !res.sourceSessionId || !res.sourceFingerprint) {
      return { ok: false, error: NOTHING_TO_COPY };
    }
    const built = buildCopyDrafts(res.source);
    if (built.length === 0) return { ok: false, error: NO_AREAS };
    return {
      ok: true,
      drafts: built,
      sourceSessionId: res.sourceSessionId,
      sourceFingerprint: res.sourceFingerprint,
      sourceStartedAt: res.sourceStartedAt,
    };
  }

  async function submitCommit(env: RetryEnvelope): Promise<CommitOutcome> {
    try {
      const res = await commitWholeSessionCopyAction({
        clientId,
        sessionId,
        drafts: env.drafts.map(draftToCopyInput),
        idempotencyKey: env.idempotencyKey,
        sourceSessionId: env.sourceSessionId,
        sourceFingerprint: env.sourceFingerprint,
      });
      return res.ok
        ? {
            kind: "committed",
            createdBlockIds: res.createdBlockIds,
            idempotentReplay: res.idempotentReplay,
          }
        : { kind: "failed", error: res.error };
    } catch {
      return { kind: "unknown" };
    }
  }

  function landIn(createdBlockIds: string[]) {
    const landing = landingBlockId(createdBlockIds);
    if (landing) router.replace(fastChartUrl(clientId, sessionId, landing));
    else router.refresh();
  }

  function startFromLastSession() {
    if (fastInFlightRef.current) return;
    fastInFlightRef.current = true;
    setError(null);
    startFast(async () => {
      try {
        let env = pendingRetryRef.current;
        if (!env) {
          const loaded = await loadSource();
          if (!loaded.ok) {
            setError(loaded.error);
            return;
          }
          env = {
            drafts: loaded.drafts,
            sourceSessionId: loaded.sourceSessionId,
            sourceFingerprint: loaded.sourceFingerprint,
            idempotencyKey: crypto.randomUUID(),
          };
        }

        const outcome = await submitCommit(env);

        if (outcome.kind === "unknown") {
          pendingRetryRef.current = env;
          setAmbiguous(true);
          return;
        }

        pendingRetryRef.current = null;
        setAmbiguous(false);

        if (outcome.kind === "failed") {
          setError(outcome.error);
          return;
        }
        landIn(outcome.createdBlockIds);
      } finally {
        fastInFlightRef.current = false;
      }
    });
  }

  function buildPreview() {
    setError(null);
    startLoad(async () => {
      const loaded = await loadSource();
      if (!loaded.ok) {
        setError(loaded.error);
        return;
      }
      setDrafts(loaded.drafts);
      setSourceSessionId(loaded.sourceSessionId);
      setSourceFingerprint(loaded.sourceFingerprint);
      setSourceStartedAt(loaded.sourceStartedAt);
      setIdempotencyKey(crypto.randomUUID());
      setPhase("preview");
    });
  }

  function removeDraft(key: string) {
    setDrafts((d) => d.filter((x) => x.key !== key));
  }
  function updateDraft(next: CopyAreaDraft) {
    setDrafts((d) => d.map((x) => (x.key === next.key ? next : x)));
  }
  function cancel() {
    setDrafts([]);
    setIdempotencyKey("");
    setSourceSessionId(null);
    setSourceFingerprint(null);
    setSourceStartedAt(null);
    setError(null);
    setAmbiguous(false);
    setPhase("idle");
  }

  function commit() {
    if (drafts.length === 0 || !sourceSessionId || !sourceFingerprint) return;
    setError(null);
    startCommit(async () => {
      const outcome = await submitCommit({
        drafts,
        idempotencyKey,
        sourceSessionId,
        sourceFingerprint,
      });
      if (outcome.kind === "unknown") {
        setAmbiguous(true);
        return;
      }
      setAmbiguous(false);
      if (outcome.kind === "failed") {
        setError(outcome.error);
        return;
      }
      const created = outcome.createdBlockIds;
      cancel();
      landIn(created);
    });
  }

  if (phase === "idle" && isNewView) {
    const busy = fastStarting || loading;
    return (
      <>
        <button
          type="button"
          onClick={startFromLastSession}
          disabled={busy}
          data-testid="copy-previous-fast-start"
          className={styles.copyButton}
        >
          {fastStarting ? "Checking…" : ambiguous ? "Try again to check" : "Copy last session"}
        </button>
        <p className={styles.copyMeta}>
          {hasVisitDate(knownSourceStartedAt) && (
            <span data-testid="copy-previous-idle-source-date">
              From the visit on <VisitDate iso={knownSourceStartedAt} />
            </span>
          )}
          <button
            type="button"
            onClick={buildPreview}
            disabled={busy || ambiguous}
            data-testid="copy-previous-preview"
          >
            {loading ? "Loading…" : "Preview the copy first"}
          </button>
          {ambiguous && (
            <span role="status" data-testid="copy-previous-ambiguous" className="text-amber-700 dark:text-amber-400">
              {AMBIGUOUS_MESSAGE}
            </span>
          )}
          {error && (
            <span role="alert" className="text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
        </p>
      </>
    );
  }

  if (phase === "idle") {
    const busy = fastStarting || loading;
    return (
      <div className="flex flex-col gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm dark:border-neutral-800 dark:bg-neutral-900">
        <span className="font-medium">Start from last session</span>
        <span className="text-neutral-600 dark:text-neutral-400">
          Brings forward the treatment areas and machine settings from the
          previous visit, then opens today&apos;s chart ready to edit.
          Today&apos;s minutes, hairs, observations and notes start blank.
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={startFromLastSession}
            disabled={busy}
            data-testid="copy-previous-fast-start"
            className="rounded-md bg-neutral-900 px-4 py-2 font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {fastStarting
              ? "Checking…"
              : ambiguous
                ? "Try again to check"
                : "Start from last session"}
          </button>
          <button
            type="button"
            onClick={buildPreview}
            disabled={busy || ambiguous}
            data-testid="copy-previous-preview"
            className="rounded-md border border-neutral-300 px-4 py-2 font-medium hover:border-neutral-500 disabled:opacity-50 dark:border-neutral-700"
          >
            {loading ? "Loading…" : "Preview first"}
          </button>
        </div>
        {hasVisitDate(knownSourceStartedAt) && (
          <span
            className="text-xs text-neutral-500"
            data-testid="copy-previous-idle-source-date"
          >
            From the visit on <VisitDate iso={knownSourceStartedAt} />
          </span>
        )}
        {ambiguous && (
          <span
            role="status"
            data-testid="copy-previous-ambiguous"
            className="text-amber-700 dark:text-amber-400"
          >
            {AMBIGUOUS_MESSAGE}
          </span>
        )}
        {error && (
          <span role="alert" className="text-red-600 dark:text-red-400">
            {error}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="copy-previous-preview-panel"
      className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-white px-4 py-4 text-sm dark:border-neutral-700 dark:bg-neutral-950"
    >
      <div className="flex flex-col gap-1">
        <span className="font-medium">Preview: copy from last session</span>
        {hasVisitDate(sourceStartedAt) && (
          <span className="text-xs text-neutral-500" data-testid="copy-previous-source-date">
            From the visit on <VisitDate iso={sourceStartedAt} />
          </span>
        )}
        <span className="text-neutral-600 dark:text-neutral-400">
          {drafts.length} area{drafts.length === 1 ? "" : "s"} ready. This is a
          preview only, nothing is saved yet. Edit anything below; machine
          settings copy over, but today&apos;s minutes start blank. Remove any you
          don&apos;t want, then confirm.
        </span>
      </div>

      <ul className="flex flex-col gap-3">
        {drafts.map((d) => (
          <CopyDraftCard
            key={d.key}
            draft={d}
            onChange={updateDraft}
            onRemove={() => removeDraft(d.key)}
          />
        ))}
      </ul>

      {ambiguous && (
        <span
          role="status"
          data-testid="copy-previous-ambiguous"
          className="text-amber-700 dark:text-amber-400"
        >
          {AMBIGUOUS_MESSAGE}
        </span>
      )}

      {error && (
        <span role="alert" className="text-red-600 dark:text-red-400">
          {error}
        </span>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={commit}
          disabled={committing || drafts.length === 0}
          data-testid="copy-previous-commit"
          className="rounded-md bg-neutral-900 px-4 py-2 font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {committing
            ? "Adding…"
            : ambiguous
              ? "Try again to check"
              : "Add these areas to today's chart"}
        </button>
        <button
          type="button"
          onClick={buildPreview}
          disabled={loading || committing || ambiguous}
          data-testid="copy-previous-refresh"
          className="rounded-md border border-neutral-300 px-4 py-2 hover:border-neutral-500 disabled:opacity-50 dark:border-neutral-700"
        >
          Refresh
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={committing}
          data-testid="copy-previous-cancel"
          className="rounded-md border border-neutral-300 px-4 py-2 hover:border-neutral-500 disabled:opacity-50 dark:border-neutral-700"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
