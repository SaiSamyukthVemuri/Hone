"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { prefetchPreviewEditor } from "./load-preview-editor";
import { Icon } from "./icons";
import { reuseSourceName, type ReuseSource } from "@/lib/sessions/reuse-settings";

export type LastVisitOffer = {
  scope: { clientId: string; sessionId: string; draftScope: string | null };
  startedAt: string | null;
  sources: ReuseSource[];
  load: ((isOpen: () => boolean) => Promise<ReuseSource[]>) | null;
  none: string | null;
  bringAll: (() => void) | "unavailable" | null;
};
export type ReuseOffer = { visit: ReuseSource[]; last: LastVisitOffer };

type ReuseOrigin = "visit" | LastVisitOffer["scope"];
export type ReuseRequest = { from: ReuseOrigin; source: ReuseSource };

// Constraint: a refresh can replace a capture or copied settings without changing the block and pass IDs.
function sameSource(before: ReuseSource, now: ReuseSource) {
  return before === now || (before.key === now.key && JSON.stringify(before) === JSON.stringify(now));
}

export const NO_VISIT_BLOCKS = "Nothing is recorded in this visit yet.";
export const NO_OTHER_BLOCK = "No other block is recorded in this visit.";
export const OTHER_MACHINE = "The other blocks are on another machine.";
export const LAST_OTHER_MACHINE = "The last visit has no settings for this machine.";
export const NO_SAME_SETUP = "No block with the same machine and mode is recorded.";
export const PASS_MACHINE_READINGS = "This machine's readings belong to the whole block.";
export const SAVED_MACHINE_SETTINGS = "This machine's settings are saved as you record them. Add a new block to reuse others.";

const line = (s: ReuseSource) => [s.modality, s.energyLevel].filter(Boolean).join(" · ");

export function SourceDetails({ source }: { source: ReuseSource }) {
  const readings = source.machine.requiresEntry ? ["Enter the readings again for this machine."] : source.readings;
  const details = [...readings, source.probe ? `Probe ${source.probe}` : null].filter(Boolean).join(" · ");
  return (
    <>
      <span className="font-medium">{[reuseSourceName(source), line(source)].filter(Boolean).join(" · ")}</span>
      {details && <span className="text-xs text-fg-muted">{details}</span>}
    </>
  );
}

export function ReuseActions({ readingsOnly = false, visit, visitNone, last, held, entered, onCopy, asked: request, onAsk }: {
  readingsOnly?: boolean;
  visit: ReuseSource[];
  visitNone: string | null;
  last: LastVisitOffer;
  held: boolean;
  entered: boolean;
  onCopy: (source: ReuseSource) => void;
  asked: ReuseRequest | null;
  onAsk: (request: ReuseRequest | null) => void;
}) {
  const [pendingChoice, setChoice] = useState<{ from: ReuseOrigin; sources: ReuseSource[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef<symbol | null>(null);
  useLayoutEffect(() => () => {
    active.current = null;
    setLoading(false);
  }, [last.scope]);
  useLayoutEffect(() => () => {
    setChoice(null);
    onAsk(null);
  }, [last.scope.clientId, last.scope.sessionId, last.scope.draftScope, onAsk]);

  const reuseButton = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLParagraphElement>(null);
  const choosingLast = pendingChoice?.from === last.scope;
  const sameChoices = pendingChoice?.from === "visit" && pendingChoice.sources.length === visit.length
    && pendingChoice.sources.every((s, i) => sameSource(s, visit[i]));
  const choice = !held && (choosingLast || sameChoices) ? pendingChoice : null;
  const stillOffered = request?.from === "visit" && visit.some((s) => !s.unavailable && sameSource(request.source, s));
  const asked = request && !held && (request.from === last.scope || stillOffered) ? request.source : null;
  useLayoutEffect(() => {
    const withdrewVisit = (pendingChoice?.from === "visit" && !choice) || (request?.from === "visit" && !asked);
    if (pendingChoice && !choice) setChoice(null);
    if (request && !asked) onAsk(null);
    if (withdrewVisit && !held && document.activeElement === document.body) {
      const target = reuseButton.current?.disabled ? reasonRef.current : reuseButton.current;
      target?.focus({ preventScroll: true });
    }
  }, [pendingChoice, choice, request, asked, onAsk, held]);

  const reasonId = useId();
  const take = (source: ReuseSource, from: ReuseOrigin) => {
    setChoice(null);
    if (entered) onAsk({ source, from });
    else onCopy(source);
  };
  // Constraint: A save, edit or another chooser can start while the source is loading.
  const latest = useRef({ held, take });
  useLayoutEffect(() => {
    latest.current = { held: held || asked !== null || choice !== null, take };
  });
  const openLast = async () => {
    let sources = last.sources;
    if (last.load) {
      const request = Symbol();
      active.current = request;
      const isOpen = () => active.current === request;
      setLoading(true);
      try {
        sources = await last.load(isOpen);
      } finally {
        if (isOpen()) setLoading(false);
      }
      if (!isOpen()) return;
    }
    if (latest.current.held) return;
    if (sources.length === 1 && !sources[0].unavailable) latest.current.take(sources[0], last.scope);
    else setChoice({ from: last.scope, sources });
  };
  const reasons = [...new Set([last.none, visitNone])].filter(Boolean).join(" ");
  const bringAll = typeof last.bringAll === "function" ? last.bringAll : null;
  return (
    <div data-reuse-actions="" className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <button type="button" onClick={() => void openLast()} disabled={held || loading || last.none !== null} aria-describedby={last.none ? reasonId : undefined} data-testid="copy-last-visit" className={buttonClasses({ size: "sm" })}>
        <Icon name="copy" />{loading ? "Loading…" : "Copy last visit"}
      </button>
      <button ref={reuseButton} type="button" onClick={() => setChoice({ from: "visit", sources: visit })} disabled={held || visitNone !== null} aria-describedby={visitNone ? reasonId : undefined} data-testid="reuse-settings" className={buttonClasses({ size: "sm" })}>
        <Icon name="repeat" />Reuse settings
      </button>
      {reasons && <p ref={reasonRef} tabIndex={-1} id={reasonId} data-testid="reuse-unavailable" className="w-full text-right text-xs text-fg-muted">{reasons}</p>}
      <ConfirmDialog
        open={choice !== null}
        title={choosingLast ? "Copy last visit" : "Reuse settings"}
        description={choosingLast ? "Choose the treatment to copy the machine, probe and readings from." : "Choose the recorded treatment to copy the machine, probe and readings from."}
        onCancel={() => setChoice(null)}
      >
        {choosingLast && last.startedAt && <p className="mt-1 text-xs text-fg-muted">Visit on <FormattedDateTime iso={last.startedAt} format="date" /></p>}
        <ul className="mt-3 flex flex-col gap-2" data-testid="reuse-choices">
          {choice?.sources.map((source) => (
            <li key={source.key}>
              <button type="button" onClick={() => take(source, choice.from)} disabled={source.unavailable} data-testid="reuse-choice" className="flex min-h-11 w-full flex-col gap-0.5 rounded-lg border border-line-strong bg-surface px-3 py-2 text-left text-sm hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-60">
                <SourceDetails source={source} />
                {source.unavailable && (
                  <span className="text-xs">
                    {source.machineMismatch
                      ? "The readings do not match this machine or mode."
                      : "Its settings could not be loaded. Reload to try again."}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {choosingLast && last.bringAll === "unavailable" && (
          <p className="mt-3 text-sm text-fg-muted" data-testid="bring-last-visit-unavailable">All areas of this visit cannot be copied at once right now. Reload to try again.</p>
        )}
        {choosingLast && bringAll && (
          <button type="button"
            onMouseEnter={prefetchPreviewEditor}
            onFocus={prefetchPreviewEditor}
            onTouchStart={prefetchPreviewEditor}
            onClick={() => { setChoice(null); bringAll(); }} data-testid="bring-last-visit" className="mt-3 min-h-11 text-sm underline underline-offset-4">
            Preview all areas from this visit
          </button>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={asked !== null}
        title="Replace these settings?"
        description={asked?.machine.requiresEntry
          ? `The machine and probe change to those from ${reuseSourceName(asked)}. The current readings and probe lot are cleared. Your areas, observations, notes, minutes and hairs stay. Nothing is saved yet.`
          : readingsOnly
          ? `The readings change to those from ${asked ? reuseSourceName(asked) : "that treatment"}. Your areas, observations, notes and hairs stay. Nothing is saved yet.`
          : `The machine, probe and readings change to those from ${asked ? reuseSourceName(asked) : "that treatment"}. The probe lot is cleared. Your areas, observations, notes, minutes and hairs stay. Nothing is saved yet.`}
        confirmLabel="Copy settings"
        onConfirm={() => {
          const source = asked;
          onAsk(null);
          if (source) onCopy(source);
        }}
        onCancel={() => onAsk(null)}
      >
        {asked && <p className="mt-3 flex flex-col gap-0.5 rounded-lg border border-line bg-surface-sunken px-3 py-2 text-sm"><SourceDetails source={asked} /></p>}
      </ConfirmDialog>
    </div>
  );
}
