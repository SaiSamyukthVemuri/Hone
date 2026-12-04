"use client";

import {
  type LegacyReadingGroup,
  MULTIPLEX_CARRIED_TITLE,
  MULTIPLEX_HISTORY_TITLE,
  MULTIPLEX_CONVERT_BODY,
  MULTIPLEX_CONVERT_CANCEL,
  MULTIPLEX_CONVERT_CONFIRM,
  MULTIPLEX_CONVERT_NO_READINGS,
  MULTIPLEX_CONVERT_PENDING,
  MULTIPLEX_CONVERT_PHOTOS_CHECKING,
  multiplexConvertPhotosLine,
  MULTIPLEX_CONVERT_TITLE,
} from "@/lib/machines/multiplex-convert";

// HON-8: the explicit step that switches a SAVED legacy area to MultiPlex. It lists, read-only, the readings that will be replaced, and changes NOTHING until
// the button is pressed. Cancel only closes it. The work is done by convertAreaToMultiplexAction (see lib/machines/multiplex-convert.ts).
export function MultiplexConvertPanel({
  carried,
  groups,
  passCount,
  notice,
  onContinue,
  photoCount,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  /** What the switch copies to the new area. */
  carried: readonly { label: string; value: string }[];
  /** EVERY reading the switch retires: the area's setup, then each live pass. */
  groups: readonly LegacyReadingGroup[];
  /** How many live passes the switch voids. */
  passCount: number;
  /** Something to read before moving on (a late pass was set aside). While set, the only button continues to the new area. */
  notice?: string | null;
  onContinue?: () => void;
  /** null = still counting, -1 = could not be read, else the live photos on this area. */
  photoCount: number | null;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section
      data-testid="multiplex-convert-panel"
      aria-label={MULTIPLEX_CONVERT_TITLE}
      className="flex max-w-xl min-w-0 flex-col gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800 dark:bg-amber-950/40"
    >
      <h3 className="text-base font-semibold">{MULTIPLEX_CONVERT_TITLE}</h3>
      <p className="text-neutral-800 dark:text-neutral-200">{MULTIPLEX_CONVERT_BODY}</p>
      {carried.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="multiplex-convert-carried">
          <span className="font-medium">{MULTIPLEX_CARRIED_TITLE}</span>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {carried.map((r) => (
              <li key={r.label} className="flex flex-wrap gap-x-2"><span className="text-neutral-700 dark:text-neutral-300">{r.label}</span><span className="font-medium">{r.value}</span></li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <span className="font-medium">{MULTIPLEX_HISTORY_TITLE}: the readings below are replaced by new MultiPlex readings</span>
        {groups.length === 0 ? (
          <span data-testid="multiplex-convert-readings" className="text-neutral-700 dark:text-neutral-300">
            {MULTIPLEX_CONVERT_NO_READINGS}
          </span>
        ) : (
          <div data-testid="multiplex-convert-readings" className="flex flex-col gap-2">
            {groups.map((g) => (
              <div key={g.title} className="flex flex-col gap-0.5">
                <span className="text-xs font-medium uppercase tracking-wide text-neutral-600 dark:text-neutral-400">{g.title}</span>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {g.rows.map((r) => (
                    <li key={r.label} className="flex flex-wrap gap-x-2">
                      <span className="text-neutral-700 dark:text-neutral-300">{r.label}</span>
                      <span className="font-medium">{r.value}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {passCount > 0 && (
          <span data-testid="multiplex-convert-pass-count" className="text-neutral-700 dark:text-neutral-300">
            {passCount === 1 ? "1 pass in this area is removed with it." : `${passCount} passes in this area are removed with it.`}
          </span>
        )}
      </div>
      {photoCount === null ? (
        <p data-testid="multiplex-convert-photos" className="text-neutral-700 dark:text-neutral-300">{MULTIPLEX_CONVERT_PHOTOS_CHECKING}</p>
      ) : multiplexConvertPhotosLine(photoCount) ? (
        <p data-testid="multiplex-convert-photos" className="font-medium">{multiplexConvertPhotosLine(photoCount)}</p>
      ) : null}
      {notice && (
        <p role="status" data-testid="multiplex-convert-notice" className="font-medium">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="multiplex-convert-error" className="font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {notice ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="multiplex-convert-continue" onClick={onContinue} className="min-h-11 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900">
            Open the MultiPlex area
          </button>
        </div>
      ) : (
      <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="multiplex-convert-confirm"
            disabled={pending || photoCount === null}
            onClick={onConfirm}
            className="min-h-11 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
          >
            {pending ? MULTIPLEX_CONVERT_PENDING : MULTIPLEX_CONVERT_CONFIRM}
          </button>
          <button
            type="button"
            data-testid="multiplex-convert-cancel"
            disabled={pending}
            onClick={onCancel}
            className="min-h-11 rounded-md border border-neutral-300 px-4 text-sm disabled:opacity-50 dark:border-neutral-700"
          >
            {MULTIPLEX_CONVERT_CANCEL}
          </button>
        </div>
      )}
    </section>
  );
}
