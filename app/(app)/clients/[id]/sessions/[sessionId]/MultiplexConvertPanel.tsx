"use client";

import {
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
  rows,
  photoCount,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  rows: readonly { label: string; value: string }[];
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
      <div className="flex flex-col gap-1">
        <span className="font-medium">Readings that will be replaced</span>
        {rows.length === 0 ? (
          <span data-testid="multiplex-convert-readings" className="text-neutral-700 dark:text-neutral-300">
            {MULTIPLEX_CONVERT_NO_READINGS}
          </span>
        ) : (
          <ul data-testid="multiplex-convert-readings" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {rows.map((r) => (
              <li key={r.label} className="flex flex-wrap gap-x-2">
                <span className="text-neutral-700 dark:text-neutral-300">{r.label}</span>
                <span className="font-medium">{r.value}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {photoCount === null ? (
        <p data-testid="multiplex-convert-photos" className="text-neutral-700 dark:text-neutral-300">{MULTIPLEX_CONVERT_PHOTOS_CHECKING}</p>
      ) : multiplexConvertPhotosLine(photoCount) ? (
        <p data-testid="multiplex-convert-photos" className="font-medium">{multiplexConvertPhotosLine(photoCount)}</p>
      ) : null}
      {error && (
        <p role="alert" data-testid="multiplex-convert-error" className="font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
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
    </section>
  );
}
