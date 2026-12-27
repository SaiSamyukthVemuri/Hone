import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";

export function CurrentPill() {
  return (
    <span
      data-testid="today-current-pill"
      className="inline-flex items-center rounded-full bg-accent px-2 py-0.5 text-[11px] leading-4 font-medium text-on-accent dark:bg-blue-500 dark:text-white"
    >
      Current
    </span>
  );
}

export function NextPill() {
  return (
    <span
      data-testid="today-next-pill"
      className="inline-flex items-center rounded-full border border-line-strong px-2 text-[11px] leading-4 font-medium text-fg"
    >
      Next
    </span>
  );
}

const CARD_ON_FILE_LABEL: Record<CardOnFileStatus, string> = {
  card_on_file: "Card on file",
  no_card: "No card",
  unavailable: "Card status unavailable",
};

const CARD_ON_FILE_CLASS: Record<CardOnFileStatus, string> = {
  card_on_file:
    "bg-success-surface text-success-fg dark:bg-emerald-900/40 dark:text-emerald-200",
  no_card: "bg-warning-surface text-warning-fg dark:bg-amber-900/40 dark:text-amber-200",
  unavailable:
    "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300",
};

export function CardOnFilePill({ status }: { status: CardOnFileStatus | null }) {
  if (status === null) return null;
  return (
    <span
      data-testid="today-card-status"
      data-card-status={status}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium ${CARD_ON_FILE_CLASS[status]}`}
    >
      {CARD_ON_FILE_LABEL[status]}
    </span>
  );
}
