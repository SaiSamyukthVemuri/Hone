"use client";

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="rounded-md bg-neutral-900 px-5 py-3 text-sm font-medium text-white hover:bg-neutral-800 print:hidden dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
    >
      Print / Save PDF
    </button>
  );
}
