import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { addDays } from "@/lib/booking/tz";
import type { QuickbooksDateFormat } from "@/lib/finance/quickbooks-export";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const QUICKBOOKS_EXPORT_PATH = "/financials/statement/export.csv";
export function quickbooksDateHint(format: QuickbooksDateFormat): string {
  return `Dates are written ${format}. When QuickBooks asks for the date format, choose ${format}.`;
}

export const QUICKBOOKS_EXPORT_HINT =
  "One row per payment and refund, refunds as negative amounts. Payments still settling or in another currency are left out. QuickBooks Online takes up to 1,000 rows per upload: Banking, Upload from file. Stripe's fee is not recorded in Hone, so that column is blank.";

export const QUICKBOOKS_DATE_BASIS_OPTIONS = [
  { value: "visit", label: "Visit date", hint: "Dated by the visit. Totals match Statements." },
  { value: "transaction", label: "Transaction date", hint: "Dated by the day the money moved, so a December refund for a November visit is in December." },
] as const;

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
        <fieldset className="flex basis-full flex-col gap-2 text-sm text-fg">
          <legend className="mb-1 font-medium">Date each row by</legend>
          {QUICKBOOKS_DATE_BASIS_OPTIONS.map((o) => (
            <label key={o.value} className={cx("flex items-start gap-2", CONTROL_MIN_TOUCH)}>
              <input type="radio" name="basis" value={o.value} defaultChecked={o.value === "visit"} className={cx("mt-1", FOCUS_RING)} />
              <span>
                <span className="block">{o.label}</span>
                <span className="block text-fg-muted">{o.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className={BUTTON}>
          Download CSV
        </button>
      </form>
      <p className="mt-3 text-sm text-fg-muted">
        {quickbooksDateHint(dateFormat)} {QUICKBOOKS_EXPORT_HINT}
      </p>
    </details>
  );
}

export const QUICKBOOKS_SALES_TAX_HINT =
  "One row per sale with its tax: the tax name and rate recorded at the sale, then net, tax and gross. Sales are dated by the visit, refunds that gave tax back by the day they were confirmed, as negative amounts. Untaxed sales are left out.";

export function QuickbooksSalesTaxForm({ studioId, startLocal, endLocalExclusive, dateFormat }: { studioId: string; startLocal: string; endLocalExclusive: string; dateFormat: QuickbooksDateFormat }) {
  return (
    <details className="rounded-xl border border-line bg-white px-[22px] py-4 max-[540px]:px-3">
      <summary className={cx("cursor-pointer font-semibold text-fg", FOCUS_RING)}>Export sales tax for QuickBooks</summary>
      <form method="get" action={QUICKBOOKS_EXPORT_PATH} className="mt-4 flex flex-wrap items-end gap-3">
        <input type="hidden" name={PAGE_STUDIO_PARAM} value={studioId} />
        <input type="hidden" name="report" value="sales_tax" />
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
        {quickbooksDateHint(dateFormat)} {QUICKBOOKS_SALES_TAX_HINT}
      </p>
    </details>
  );
}
