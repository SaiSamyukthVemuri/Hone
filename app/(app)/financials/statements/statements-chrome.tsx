import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { PendingLink } from "@/components/pending-link";
import { MonthPickerInput } from "./month-picker-input";
import { CONTROL_MIN_TOUCH, FOCUS_RING, PRESS_TRANSITION, cx } from "@/components/ui/control-base";
import { SEGMENT_TRACK, segmentClass as sharedSegmentClass } from "@/components/ui/segmented-control";
import { depositsHref } from "@/lib/billing/deposit";
import { depositsEnabled } from "@/lib/billing/deposits-gate";
import { shiftYearMonth, STATEMENT_MIN_MONTH, type YearMonth } from "@/lib/finance/statement-period";
import type { PillTone } from "@/lib/finance/statement-methods";
import { STATEMENT_TABS, tabHref, type StatementsTab } from "@/lib/finance/statement-screen";

export const PILL_TONE: Record<PillTone, string> = {
  success: "bg-success-surface text-success-fg",
  warning: "bg-warning-surface text-warning-fg",
  neutral: "bg-status-neutral-surface text-status-neutral-fg",
};
export const SUMMARY_TONE = "border border-line bg-surface";
export const SEGMENT_GROUP = SEGMENT_TRACK;
export const segmentClass = (active: boolean) => sharedSegmentClass(active);

export function StatementsTabs({ active, month }: { active: StatementsTab | "deposits"; month: YearMonth }) {
  return (
    <nav aria-label="Statements" className={SEGMENT_GROUP}>
      {STATEMENT_TABS.map((t) => (
        <PendingLink key={t.key} href={tabHref(t.key, month)} aria-current={t.key === active ? "page" : undefined} className={segmentClass(t.key === active)}>
          {t.label}
        </PendingLink>
      ))}
      {depositsEnabled() ? (
        <PendingLink href={depositsHref(month)} aria-current={active === "deposits" ? "page" : undefined} className={segmentClass(active === "deposits")}>
          Deposits
        </PendingLink>
      ) : null}
    </nav>
  );
}

const ARROW = cx("inline-flex w-9 items-center justify-center rounded-lg border border-line-strong bg-white text-fg hover:bg-surface-sunken active:bg-line", CONTROL_MIN_TOUCH, FOCUS_RING, PRESS_TRANSITION);
const PICKER = cx("w-[185px] max-w-full rounded-lg border border-line-strong bg-white px-2 text-fg", CONTROL_MIN_TOUCH, FOCUS_RING);

export function MonthControls({ base, month, maxMonth, extra = "" }: { base: string; month: YearMonth; maxMonth: YearMonth; extra?: string }) {
  const prev = shiftYearMonth(month, -1);
  const next = shiftYearMonth(month, 1);
  const href = (m: YearMonth) => `${base}?month=${m}${extra}`;
  return (
    <div className="flex items-center gap-1 text-sm">
      {prev >= STATEMENT_MIN_MONTH ? (
        <PendingLink href={href(prev)} className={ARROW}>
          <span aria-hidden="true">‹</span>
          <span className="sr-only">Previous month</span>
        </PendingLink>
      ) : null}
      <PendingGetForm native action={base} className="flex items-center gap-1" aria-label="Choose a month">
        {extra ? <input type="hidden" name="view" value="month" /> : null}
        <label className="text-fg">
          <span className="sr-only">Month</span>
          <MonthPickerInput defaultValue={month} min={STATEMENT_MIN_MONTH} max={maxMonth} className={PICKER} />
        </label>
        <PendingSubmit className="sr-only focus:not-sr-only focus:rounded-lg focus:border focus:border-line-strong focus:bg-white focus:px-3 focus:py-2">Show month</PendingSubmit>
      </PendingGetForm>
      {next <= maxMonth ? (
        <PendingLink href={href(next)} className={ARROW}>
          <span aria-hidden="true">›</span>
          <span className="sr-only">Next month</span>
        </PendingLink>
      ) : (
        <span aria-hidden="true" className={cx("inline-flex w-9 items-center justify-center rounded-lg border border-line-strong bg-white text-fg opacity-35", CONTROL_MIN_TOUCH)}>›</span>
      )}
    </div>
  );
}
