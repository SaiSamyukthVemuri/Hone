"use client";

import { useActionState } from "react";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { actionClass, FIELD } from "@/components/admin/kit";
import { INVOICE_OUTCOMES, type InvoiceReview } from "@/lib/admin/business/tax-reviews";
import { reviewInvoiceAction, reviewRegistrationAction, type ReviewState } from "./review-actions";

const LABEL = "block text-sm font-bold leading-6";
const Said = ({ state, id }: { state: ReviewState; id: string }) => <p id={id} role={state && !state.ok ? "alert" : "status"} className={cx("text-sm", state && !state.ok ? "text-danger-fg" : "text-success-fg")}>{state?.message}</p>;

export function InvoiceReviewForm({ invoice, studio, review }: { invoice: string; studio: string; review: InvoiceReview | null }) {
  const [state, run, pending] = useActionState<ReviewState, FormData>(reviewInvoiceAction, null);
  const said = "said-" + invoice;
  return (
    <form action={run} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="invoice" value={invoice} />
      <label className={LABEL}>What you found<span className="sr-only"> for {studio}</span>
        <select key={"o" + review?.at} name="outcome" defaultValue={review?.outcome ?? ""} aria-invalid={state?.field === "outcome" || undefined} aria-describedby={said} className={cx(FIELD, "block h-11 w-56 font-normal")}>
          <option value="" disabled>Choose</option>
          {Object.entries(INVOICE_OUTCOMES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className={cx(LABEL, "min-w-56 flex-1")}>Note
        <input key={"n" + review?.at} name="note" maxLength={500} defaultValue={review?.note ?? ""} aria-invalid={state?.field === "note" || undefined} aria-describedby={said} className={cx(FIELD, "block h-11 w-full font-normal")} />
      </label>
      <button type="submit" disabled={pending} className={cx(actionClass("light", "px-5"), "min-h-[2.75rem] disabled:opacity-60")}>{pending ? "Saving…" : "Save"}</button>
      <div className="basis-full empty:hidden"><Said state={state} id={said} /></div>
    </form>
  );
}

export type KnownRegistration = { entity: string; type: string; number: string; effectiveOn: string; confirmedWith: string };
export function RegistrationForm({ place, name, known }: { place: string; name: string; known: KnownRegistration | null }) {
  const [state, run, pending] = useActionState<ReviewState, FormData>(reviewRegistrationAction, null);
  const input = (field: keyof KnownRegistration, label: string, hint: string, more: { type?: string; maxLength?: number } = {}) => (
    <label className={LABEL}>{label}
      <input name={field} defaultValue={known?.[field] ?? ""} required {...more} aria-invalid={state?.field === field || undefined} aria-describedby={state?.field === field ? "registration-said" : undefined} className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} />
      <span className="block pt-1 text-[0.8125rem] font-normal leading-5 text-fg-muted">{hint}</span>
    </label>
  );
  return (
    <form action={run} className="grid gap-5">
      <input type="hidden" name="place" value={place} />
      {input("entity", "Selling entity", "The legal name on the registration.", { maxLength: 200 })}
      <div className="grid gap-5 sm:grid-cols-2">
        {input("type", "Registration type", "As the tax office calls it.", { maxLength: 80 })}
        {input("number", "Registration number", "Shown later only by its last four characters.", { maxLength: 80 })}
        {input("effectiveOn", "Effective date", "The first day the registration counts.", { type: "date" })}
        {input("confirmedWith", "Confirmed with", "For example your accountant.", { maxLength: 200 })}
      </div>
      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[0.9375rem]">
        <input type="checkbox" name="confirmed" value="yes" required className={cx("size-[1.0625rem] shrink-0 cursor-pointer accent-[var(--color-accent)]", FOCUS_RING)} />These details for {name} are confirmed.
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={pending} className={cx(actionClass(), "disabled:opacity-60")}>{pending ? "Saving…" : "Save the confirmed details"}</button>
        <Said state={state} id="registration-said" />
      </div>
    </form>
  );
}
