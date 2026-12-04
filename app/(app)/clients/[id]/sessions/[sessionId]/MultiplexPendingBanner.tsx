"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { areaPhotoCountAction, finishMultiplexSwitchAction } from "./convert-multiplex-actions";
import {
  MULTIPLEX_FINISH_BACK,
  MULTIPLEX_FINISH_BODY,
  MULTIPLEX_FINISH_CONFIRM,
  MULTIPLEX_FINISH_TITLE,
  type LegacyReadingGroup,
  MULTIPLEX_CARRIED_TITLE,
  MULTIPLEX_HISTORY_TITLE,
  MULTIPLEX_CONVERT_NO_READINGS,
  MULTIPLEX_CONVERT_PHOTOS_CHECKING,
  MULTIPLEX_PENDING_ACTION,
  MULTIPLEX_PENDING_BODY,
  MULTIPLEX_PENDING_KEEP,
  MULTIPLEX_PENDING_TITLE,
  multiplexConvertPhotosLine,
} from "@/lib/machines/multiplex-convert";

// HON-8: a legacy area with a MultiPlex look-alike in the same visit. It may be a switch that was interrupted, or a second area on purpose, and the page cannot
// tell which, so it only OFFERS. "Finish" RETIRES this earlier area (it never makes one: finishMultiplexSwitchAction verifies the twin on the server); "Keep both
// areas" dismisses the offer on this device. Photos are never removed or changed.
const keepKey = (blockId: string) => `hone.mpx-keep-both.${blockId}`;
function readKept(blockId: string): boolean {
  try { return window.localStorage.getItem(keepKey(blockId)) === "1"; } catch { return false; }
}

export function MultiplexPendingBanner({ clientId, sessionId, blockId, twinBlockId, legacyUpdatedAt, legacyPassIds, legacyCaptureIds = [], groups, passCount, carried }: { legacyUpdatedAt: string; legacyPassIds: readonly string[]; legacyCaptureIds?: readonly string[]; carried: readonly { label: string; value: string }[]; clientId: string; sessionId: string; blockId: string; twinBlockId: string; groups: readonly LegacyReadingGroup[]; passCount: number }) {
  const router = useRouter();
  const [kept, setKept] = useState(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [photoCount, setPhotoCount] = useState<number | null>(null);
  useEffect(() => { setKept(readKept(blockId)); }, [blockId]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    areaPhotoCountAction({ clientId, sessionId, blockId })
      .then((r) => { if (live) setPhotoCount(r.ok ? r.count : -1); })
      .catch(() => { if (live) setPhotoCount(-1); });
    return () => { live = false; };
  }, [open, clientId, sessionId, blockId]);
  if (kept) return null;
  function keepBoth() {
    try { window.localStorage.setItem(keepKey(blockId), "1"); } catch { /* the offer simply returns on reload */ }
    setKept(true);
  }
  async function finish() {
    setPending(true);
    setError(null);
    try {
      const r = await finishMultiplexSwitchAction({ clientId, sessionId, legacyBlockId: blockId, twinBlockId, legacyUpdatedAt, legacyPassIds: [...legacyPassIds], legacyCaptureIds: [...legacyCaptureIds] });
      // A refusal re-reads the chart, so the pass count and the version shown are the current ones.
      if (!r.ok) { setError(r.error); router.refresh(); }
      else if (r.notice) setNotice(r.notice);
      else router.refresh();
    } catch {
      setError("The answer was lost. Reload the chart to see whether the earlier area was removed. Nothing new was made.");
    } finally {
      setPending(false);
    }
  }
  const photos = photoCount === null ? MULTIPLEX_CONVERT_PHOTOS_CHECKING : multiplexConvertPhotosLine(photoCount);
  return (
    <div data-testid="multiplex-convert-pending" role="status" className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <p className="font-medium">{MULTIPLEX_PENDING_TITLE}</p>
      <p>{MULTIPLEX_PENDING_BODY}</p>
      {open && (
        <section data-testid="multiplex-finish-panel" aria-label={MULTIPLEX_FINISH_TITLE} className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">{MULTIPLEX_FINISH_TITLE}</h3>
          <p>{MULTIPLEX_FINISH_BODY}</p>
          {carried.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="multiplex-finish-carried">
              <span className="font-medium">{MULTIPLEX_CARRIED_TITLE}</span>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{carried.map((r) => <li key={r.label} className="flex flex-wrap gap-x-2"><span>{r.label}</span><span className="font-medium">{r.value}</span></li>)}</ul>
            </div>
          )}
          <span className="font-medium">{MULTIPLEX_HISTORY_TITLE}</span>
          {groups.length === 0 ? (
            <span data-testid="multiplex-finish-readings">{MULTIPLEX_CONVERT_NO_READINGS}</span>
          ) : (
            <div data-testid="multiplex-finish-readings" className="flex flex-col gap-2">
              {groups.map((g) => (
                <div key={g.title} className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium uppercase tracking-wide">{g.title}</span>
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {g.rows.map((r) => (
                      <li key={r.label} className="flex flex-wrap gap-x-2"><span>{r.label}</span><span className="font-medium">{r.value}</span></li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {passCount > 0 && <span data-testid="multiplex-finish-pass-count">{passCount === 1 ? "1 pass in this area is removed with it." : `${passCount} passes in this area are removed with it.`}</span>}
          {photos && <p data-testid="multiplex-finish-photos" className="font-medium">{photos}</p>}
        </section>
      )}
      {notice && (
        <div className="flex flex-col gap-2">
          <p role="status" data-testid="multiplex-finish-notice" className="font-medium">{notice}</p>
          <button type="button" data-testid="multiplex-finish-continue" onClick={() => router.refresh()} className="min-h-11 self-start rounded-md border border-amber-700 px-4 text-sm font-medium">OK</button>
        </div>
      )}
      {error && <p role="alert" data-testid="multiplex-convert-pending-error" className="font-medium">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {!open ? (
          <button type="button" data-testid="multiplex-convert-pending-finish" onClick={() => setOpen(true)} className="min-h-11 rounded-md border border-amber-700 px-4 text-sm font-medium">
            {MULTIPLEX_PENDING_ACTION}
          </button>
        ) : (
          <>
            <button type="button" data-testid="multiplex-finish-confirm" disabled={pending || photoCount === null} onClick={finish} className="min-h-11 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900">
              {pending ? "Removing…" : MULTIPLEX_FINISH_CONFIRM}
            </button>
            <button type="button" data-testid="multiplex-finish-back" disabled={pending} onClick={() => { setOpen(false); setError(null); }} className="min-h-11 rounded-md border border-neutral-300 px-4 text-sm disabled:opacity-50 dark:border-neutral-700">
              {MULTIPLEX_FINISH_BACK}
            </button>
          </>
        )}
        <button type="button" data-testid="multiplex-keep-both" disabled={pending} onClick={keepBoth} className="min-h-11 rounded-md border border-neutral-300 px-4 text-sm disabled:opacity-50 dark:border-neutral-700">
          {MULTIPLEX_PENDING_KEEP}
        </button>
      </div>
    </div>
  );
}
