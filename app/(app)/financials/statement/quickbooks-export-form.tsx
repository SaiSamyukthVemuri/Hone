import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { addDays } from "@/lib/booking/tz";
import type { QuickbooksDateFormat } from "@/lib/finance/quickbooks-export";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const QUICKBOOKS_EXPORT_PATH = "/financials/statement/export.csv";
export function quickbooksDateHint(format: QuickbooksDateFormat): string {
  return `Dates are written ${format}. When QuickBooks asks for the date format, choose ${format}.`;
}

export const QUICKBOOKS_EXPORT_HINT =
  "Every payment and refund for visits in these dates, one row each, refunds as negative amounts. Rows are dated by the visit, so the totals match Statements. Payments still settling or in another currency are left out. QuickBooks Online takes up to 1,000 rows per upload: Banking, Upload from file. This file does not include Stripe's fee, so that column is blank.";

const INPUT = cx("rounded-lg border border-line-strong bg-white px-3 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING);
const BUTTON = cx("inline-flex items-center rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-sunken", CONTROL_MIN_TOUCH, FOCUS_RING);

export function QuickbooksExportForm({ studioId, startLocal, endLocalExclusive, dateFormat }: { studioId: string; startLocal: string; endLocalExclusive: string; dateFormat: QuickbooksDateFormat }) {
  return (
    <details className="rounded-xl border border-line bg-white px-[22px] py-4 max-[540px]:px-3">
      <summary className={cx("cursor-pointer font-semibold text-fg", FOCUS_RING)}>Export payments for QuickBooks</summary>
      <form method="get" action={QUICKBOOKS_EXPORT_PATH} className="mt-4 flex flex-wrap items-end gap-3">
        <input type="hidden" name={PAGE_STUDIO_PARAM} value={studioId} />
        <label className="flex flex-col gap-1 text-sm text-fg">
          From
          <input type="date" name="from" required defaultValue={startLocal} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-fg">
          To
          <input type="date" name="to" required defaultValue={addDays(endLocalExclusive, -1)} className={INPUT} />
        </label>
        <button type="submit" className={BUTTON}>
          Download CSV
        </button>
      </form>
      <p className="mt-3 text-sm text-fg-muted">
        {quickbooksDateHint(dateFormat)} {QUICKBOOKS_EXPORT_HINT} Card disputes are not taken off. Check Stripe.
      </p>
    </details>
  );
}
