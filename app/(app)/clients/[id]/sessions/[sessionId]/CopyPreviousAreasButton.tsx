export function CopyPreviousAreasButton() {
  return (
    <div
      role="status"
      className="flex flex-col gap-1 rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
    >
      <span className="font-medium">Copy all areas from last session</span>
      <span className="text-neutral-600 dark:text-neutral-400">
        Temporarily unavailable while we upgrade it to preserve complete settings
        safely. You can still use <strong>Copy settings</strong> inside an
        individual treatment area.
      </span>
    </div>
  );
}
