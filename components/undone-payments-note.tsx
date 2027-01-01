import { FormattedDateTime } from "@/components/formatted-date-time";
import { formatCadFromCents } from "@/lib/billing/cad-amount";
import { SETTLEMENT_ACTION_LABEL, type UndonePayments } from "@/lib/billing/settlement-types";

export function UndonePaymentsNote({ undone }: { undone: UndonePayments | null | undefined }) {
  if (!undone) return null;
  if (!undone.ok) {
    return (
      <p role="status" className="mt-3 text-xs text-neutral-600 dark:text-neutral-400">
        Undone payment records could not be loaded. Reload to see them.
      </p>
    );
  }
  if (undone.records.length === 0) return null;
  return (
    <ul data-testid="undone-payments" className="mt-3 flex flex-col gap-2 text-xs text-neutral-600 dark:text-neutral-400">
      {undone.records.map((r) => (
        <li key={r.id} className="break-words">
          <span className="font-medium">
            Undone {"·"} {SETTLEMENT_ACTION_LABEL[r.method]} {"·"} {formatCadFromCents(r.amountCents)}
          </span>
          <br />
          Recorded <FormattedDateTime iso={r.recordedAt} />. Undone <FormattedDateTime iso={r.undoneAt} />
          {r.undoneBy ? ` by ${r.undoneBy}` : ""}.
          <br />
          Reason: {r.reason}
        </li>
      ))}
    </ul>
  );
}
