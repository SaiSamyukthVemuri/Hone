"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { Option, OptionGroup } from "@/components/ui/option";
import { addDays, todayInTz } from "@/lib/booking/tz";
import { BILLING_IS_OFF, isIn, kindsOf, TAX_PLACES, taxPlace, type TaxPlace } from "@/lib/subscriptions/tax-places";
import { endTaxAction, startTaxAction, type TaxField, type TaxFormResult } from "./actions";

export type AffectedStudio = { name: string; country: string | null; state: string | null; renews: string | null };
type Props = { request: string; studios: AffectedStudio[] } & (
  | { mode: "start" }
  | { mode: "end" | "cancel"; registration: string; place: string }
);

const ANSWER: Record<Exclude<TaxFormResult["status"], "done" | "unannounced" | "soon" | "invalid" | "refused">, string> = {
  exists: "Stripe already has an entry for this place at that time. Nothing changed.",
  changed: "This entry changed since you opened the page. Go back to Taxes and look again.",
  unsaved: "Hone could not write this to the history, so nothing changed. Try again.",
  unread: "Stripe did not tell Hone everything it needs for this, so nothing changed. Try again.",
  unknown: "No answer from Stripe. Go back to Taxes to see whether it changed.",
  draft: "A studio there has an invoice that Stripe did not finish, and this tax could be added to it later. Finish or delete that draft in Stripe first.",
  off: BILLING_IS_OFF,
};
const KIND = {
  standard: { label: "Normal", description: "The usual registration with a GST/HST number." },
  simplified: { label: "Simplified", description: "For businesses outside Canada that sell to people without a GST/HST number." },
};
const GROUPS = [{ label: "Canada", country: "CA" }, { label: "United States", country: "US" }] as const;
const dayText = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
const label = (place: TaxPlace) => `${place.name}, ${place.tax}`;

export function TaxChangeForm(props: Props) {
  const router = useRouter();
  const [key, setKey] = useState(props.mode === "start" ? "" : props.place);
  const [kind, setKind] = useState("");
  const [when, setWhen] = useState<"" | "now" | "day">(props.mode === "cancel" ? "now" : "");
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [name, setName] = useState("");
  const [asking, setAsking] = useState(false);
  const [wrong, setWrong] = useState<{ field: TaxField; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const place = taxPlace(key);
  const tomorrow = place ? addDays(todayInTz(place.zone), 1) : "";
  const affected = place ? props.studios.filter((studio) => isIn(place, studio)) : [];
  const verb = { start: "Start collecting", end: "Stop collecting", cancel: "Cancel the start" }[props.mode];

  const ask = () => {
    const next = !place ? { field: "place" as const, message: "Choose a place." }
      : kindsOf(place).length > 0 && props.mode === "start" && !kind ? { field: "kind" as const, message: "Choose the kind Hone is registered for." }
      : when === "" || (when === "day" && day < tomorrow) ? { field: "day" as const, message: when === "" ? "Choose when." : "Choose a day after today." }
      : reason.trim() === "" ? { field: "reason" as const, message: "Write down why." } : null;
    setWrong(next);
    setError(null);
    if (next) document.getElementById(next.field)?.focus();
    else setAsking(true);
  };
  const send = () =>
    start(async () => {
      try {
        const input = { request: props.request, day: when === "now" ? "now" : day, reason, name };
        const result = props.mode === "start" ? await startTaxAction({ ...input, place: key, kind })
          : await endTaxAction({ ...input, registration: props.registration, state: props.mode === "end" ? "active" : "coming" });
        if (result.status === "done" || result.status === "unannounced") return router.push("/admin/taxes");
        if (result.status === "soon") {
          const next = result.day ? `The first day that works is ${dayText(result.day)}. It is filled in.` : "No day in the next month works.";
          setWrong({ field: "day", message: `A studio there renews too close to this start, so its owner could not hear about the tax in time. ${next}` });
          if (result.day) { setWhen("day"); setDay(result.day); }
          return setAsking(false);
        }
        if (result.status === "invalid") {
          setWrong({ field: result.field, message: result.message });
          if (result.field !== "name") setAsking(false);
          return;
        }
        setError(result.status === "refused" ? `Stripe did not accept this, so nothing changed. It says: ${result.said}` : ANSWER[result.status]);
      } catch {
        setError("No answer from Hone. Go back to Taxes to see whether it changed.");
      }
    });
  const problem = (field: TaxField) => wrong?.field === field ? <span id={`${field}-problem`} role="alert" className="text-sm font-normal text-danger-fg">{wrong.message}</span> : null;
  const marked = (field: TaxField) => wrong?.field === field ? { "aria-invalid": true, "aria-describedby": `${field}-problem` } : {};
  const date = when === "day" && day ? `on ${dayText(day)}` : "now";
  const count = affected.length === 1 ? "1 studio" : `${affected.length} studios`;
  const none = place ? `No studio pays from ${place.name} yet` : "";
  const reach = affected.length === 0 ? none + "." : `This affects ${count} today.`;

  return (
    <form noValidate onSubmit={(event) => { event.preventDefault(); ask(); }} className="flex flex-col gap-6">
      {props.mode === "start" ? (
        <label className="flex max-w-md flex-col gap-1.5 text-sm font-medium">
          Place
          <select id="place" value={key} onChange={(event) => { setKey(event.target.value); setKind(""); setWrong(null); }} className={fieldControlClass()} {...marked("place")}>
            <option value="" disabled>Choose a place</option>
            {GROUPS.map((group) => (
              <optgroup key={group.country} label={group.label}>
                {TAX_PLACES.filter((one) => one.country === group.country).map((one) => <option key={one.key} value={one.key}>{one.country === "CA" ? label(one) : one.name}</option>)}
              </optgroup>
            ))}
          </select>
          {problem("place")}
        </label>
      ) : null}
      {props.mode === "start" && place && kindsOf(place).length > 0 ? (
        <div id="kind" tabIndex={-1} className="flex flex-col gap-1.5 outline-hidden">
          <OptionGroup legend="Which registration does Hone have?">
            {kindsOf(place).map((one) => <Option key={one} kind="radio" name="kind" value={one} checked={kind === one} onChange={() => setKind(one)} {...KIND[one]} />)}
          </OptionGroup>
          {problem("kind")}
        </div>
      ) : null}
      {props.mode !== "cancel" ? (
        <div id="day" tabIndex={-1} className="flex flex-col gap-1.5 outline-hidden">
          <OptionGroup legend={props.mode === "start" ? "When does it start?" : "When does it end?"}>
            <Option kind="radio" name="when" value="now" checked={when === "now"} onChange={() => setWhen("now")} label="Now" />
            <Option kind="radio" name="when" value="day" checked={when === "day"} onChange={() => { setWhen("day"); setDay(day || tomorrow); }} label="On a later day" />
          </OptionGroup>
          {when === "day" ? (
            <label className="flex max-w-md flex-col gap-1.5 pt-2 text-sm font-medium">
              {props.mode === "start" ? "First day with tax" : "First day without tax"}
              <input type="date" min={tomorrow} value={day} onChange={(event) => setDay(event.target.value)} className={fieldControlClass()} {...marked("day")} />
            </label>
          ) : null}
          {problem("day")}
        </div>
      ) : null}
      <label className="flex max-w-md flex-col gap-1.5 text-sm font-medium">
        Why, for Hone only
        <input id="reason" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} className={fieldControlClass()} {...marked("reason")} />
        {problem("reason")}
      </label>
      {place ? (
        <section aria-labelledby="affected" className="flex flex-col gap-2">
          <h2 id="affected" className="text-base font-semibold tracking-tight">{affected.length === 0 ? none : `${count} in ${place.name}`}</h2>
          {affected.length > 0 ? (
            <ul className="max-w-2xl divide-y divide-line border-y border-line text-sm">
              {affected.map((studio, index) => (
                <li key={index} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5">
                  <span className="min-w-0 font-medium">{studio.name}</span>
                  <span className="text-fg-muted">{studio.renews ? `Renews ${studio.renews}` : "Set to end"}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <div><Button type="submit" variant={props.mode === "start" ? "primary" : "danger"}>{verb}</Button></div>
      {place ? (
        <ConfirmDialog
          open={asking} tone={props.mode === "start" ? "default" : "danger"}
          title={props.mode === "cancel" ? `Cancel the start in ${place.name}?` : `${verb} ${place.tax === "Sales tax" ? "sales tax" : place.tax} in ${place.name} ${date}?`}
          description={props.mode === "start"
            ? `Stripe adds this tax to Hone's own invoices from then on, where its rules say so. ${reach}`
            : props.mode === "end" ? `Stripe stops adding this tax from then on. ${reach} It cannot be paused or undone, only added again.`
            : "No tax is collected there. To collect later, start again."}
          confirmLabel={verb} busyLabel="Asking Stripe" cancelLabel="Go back" pending={pending} error={error} onConfirm={send} onCancel={() => setAsking(false)}
        >
          <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
            <span>Type <span className="font-semibold">{place.name}</span> to confirm</span>
            <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" className={fieldControlClass()} {...marked("name")} />
            {problem("name")}
          </label>
        </ConfirmDialog>
      ) : null}
    </form>
  );
}
