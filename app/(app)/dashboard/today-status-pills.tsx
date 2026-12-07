import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";

export function CurrentPill() {
  return (
    <span
      data-testid="today-current-pill"
      className="inline-flex items-center rounded-full bg-blue-600 px-2 py-0.5 text-[10px] leading-3 font-semibold uppercase tracking-wider text-white dark:bg-blue-500 dark:text-white"
    >
      Current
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
    "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200",
  no_card: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  unavailable:
    "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300",
};

export function CardOnFilePill({ status }: { status: CardOnFileStatus | null }) {
  if (status === null) return null;
  return (
    <span
      data-testid="today-card-status"
      data-card-status={status}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] leading-3 font-medium uppercase tracking-wider ${CARD_ON_FILE_CLASS[status]}`}
    >
      {CARD_ON_FILE_LABEL[status]}
    </span>
  );
}
