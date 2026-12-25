"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AgreementRows } from "@/components/agreement-rows";
import { actionClass } from "@/components/admin/kit";
import { cx, FOCUS_RING } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { Option, OptionGroup } from "@/components/ui/option";
import { SwitchRow } from "@/components/ui/switch";
import { DURATIONS, INVITATION_DAYS, isPaid, lastFreeDay, parseOffer, parseStudioForm, type Duration, type FieldErrors, type StudioField, type StudioForm } from "@/lib/commercial/offer";
import { REGIONS, regionLabel } from "@/lib/commercial/regions";
import { buildStatement, longDate, teamLabel, type ClientFee, type OfferReader } from "@/lib/commercial/statement";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";
import { filterTimezoneOptions, type TimezoneOption } from "@/lib/studios/timezone-labels";
import { parsePlanKey, PLAN_KEYS, PLANS, planAmountLabel, planPriceLabel } from "@/lib/subscriptions/plans";
import { EmailPreview } from "./email-preview";
import { FrontDeskNote, type FrontDeskState } from "./front-desk-note";
import { checkBookingLinkAction, type BookingLinkCheck } from "./new/booking-link-action";

const COUNTRY = { CA: "Canada, clients pay in CAD", US: "United States, clients pay in USD" } as const;
export const isCountry = (value: string): value is keyof typeof COUNTRY => value in COUNTRY;

// Constraint: named on the server, because browsers and Node name some zones differently.
export type WizardZones = { all: TimezoneOption[] } & Record<keyof typeof COUNTRY, string[]>;
const zoneName = (zones: WizardZones, zone: string) => zones.all.find((z) => z.value === zone)?.label ?? zone;

export type Heading = { heading: React.RefObject<HTMLHeadingElement | null> };
export type FieldsProps = Heading & { form: StudioForm; errors: FieldErrors; set: <K extends StudioField>(field: K, value: StudioForm[K]) => void };

function StepTitle({ heading, children, about }: Heading & { children: ReactNode; about?: ReactNode }) {
  return (
    <header className={about ? "mb-5" : "mb-3.5"}>
      <h2 id="step-title" ref={heading} tabIndex={-1} className="text-[1.375rem] font-bold leading-8 tracking-[-0.01em] outline-hidden">{children}</h2>
      {about ? <p className="mt-1 max-w-[60ch] text-sm text-fg-muted">{about}</p> : null}
    </header>
  );
}

type TextKey = { [K in StudioField]: StudioForm[K] extends string ? K : never }[StudioField];
function Field({ field, label, hint, optional, wide, type = "text", options, rows, form, errors, set, ...input }: Omit<FieldsProps, "heading"> & {
  field: TextKey; label: string; hint?: ReactNode; optional?: boolean; wide?: boolean; type?: string; rows?: number; options?: { value: string; label: string }[];
  autoComplete?: string; inputMode?: "numeric" | "email" | "tel"; placeholder?: string; min?: string;
}) {
  const error = errors[field];
  const about = [hint ? `${field}-hint` : "", error ? `${field}-error` : ""].filter(Boolean).join(" ") || undefined;
  const shared = { id: field, name: field, value: form[field], "aria-invalid": error ? true : undefined, "aria-describedby": about, className: fieldControlClass() };
  const change = (event: { target: { value: string } }) => set(field, event.target.value);
  return (
    <div className={cx("flex min-w-0 flex-col gap-1.5", wide && "sm:col-span-2")}>
      <label htmlFor={field} className="text-sm font-medium">{label}{optional ? <span className="font-normal text-fg-muted"> (optional)</span> : null}</label>
      {options ? (
        <select {...shared} onChange={change}>
          <option value="" disabled>Choose</option>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : rows ? <textarea {...shared} rows={rows} onChange={change} /> : (
        <input autoComplete="off" {...input} {...shared} type={type} onChange={change} spellCheck={type === "email" || field === "slug" ? false : undefined} autoCapitalize={type === "email" || field === "slug" ? "none" : undefined} />
      )}
      {hint ? <div id={`${field}-hint`} className="text-xs text-fg-muted">{hint}</div> : null}
      {error ? <p id={`${field}-error`} className="text-xs font-medium text-danger-fg">{error}</p> : null}
    </div>
  );
}

const GRID = "grid gap-x-4 gap-y-4 sm:grid-cols-2";
const GROUP = "mb-3 mt-6 text-base font-bold first:mt-0";

function LinkHint({ slug, origin, onUse }: { slug: string; origin: string; onUse: (slug: string) => void }) {
  const [said, setSaid] = useState<{ slug: string; check: BookingLinkCheck } | null>(null);
  useEffect(() => {
    if (!slug) return;
    let current = true;
    const wait = setTimeout(() => {
      checkBookingLinkAction(slug).catch(() => ({ status: "failed" as const })).then((check) => { if (current) setSaid({ slug, check }); });
    }, 500);
    return () => { current = false; clearTimeout(wait); };
  }, [slug]);
  const check = said?.slug === slug ? said.check : null;
  return (
    <>
      Clients book at <span className="break-all font-mono">{origin.replace(/^https?:\/\//, "")}/book/{slug || "studio-name"}</span>
      <span role="status" className="mt-1 block empty:hidden">
        {check?.status === "free" ? <span className="text-success-fg">This link is free.</span>
          : check?.status === "failed" ? "Hone could not check whether this link is free. It is checked again when you create the studio."
          : check?.status === "taken" ? <span className="text-danger-fg">Another studio uses this link.{check.instead ? <> <button type="button" onClick={() => onUse(check.instead!)} className={cx("min-h-[44px] cursor-pointer font-bold underline sm:min-h-0", FOCUS_RING)}>Use {check.instead}</button></> : null}</span> : null}
      </span>
    </>
  );
}

function ZonePicker({ zones, country, suggested, ...props }: Omit<FieldsProps, "heading"> & { zones: WizardZones; country: keyof typeof COUNTRY; suggested: string | null }) {
  const { form, errors, set } = props;
  const [query, setQuery] = useState("");
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const tick = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(tick); }, []);
  const found = useMemo(() => (query.trim() ? filterTimezoneOptions(zones.all, query) : zones.all.filter((z) => zones[country].includes(z.value))), [zones, country, query]);
  const chosen = zones.all.find((z) => z.value === form.timezone) ?? (form.timezone ? { value: form.timezone, label: form.timezone } : null);
  const listed = chosen && !found.some((z) => z.value === chosen.value) ? [chosen, ...found] : found;
  const error = errors.timezone;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
      <label htmlFor="timezone" className="text-sm font-medium">Timezone</label>
      <div className="grid gap-2 sm:grid-cols-2">
        <input type="search" id="timezone-search" aria-label="Search timezones by city or zone" aria-controls="timezone" placeholder="Search by city or zone" autoComplete="off" value={query} className={fieldControlClass()}
          onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
        <select id="timezone" name="timezone" value={form.timezone} onChange={(event) => set("timezone", event.target.value)} aria-invalid={error ? true : undefined} aria-describedby={"timezone-hint" + (error ? " timezone-error" : "")} className={fieldControlClass()}>
          <option value="" disabled>{query.trim() ? `Choose from ${found.length} found` : "Choose"}</option>
          {listed.map((zone) => <option key={zone.value} value={zone.value}>{zone.label}</option>)}
        </select>
      </div>
      <p id="timezone-hint" className="text-xs text-fg-muted">
        {query.trim() && found.length === 0 ? "No timezone has this name. Try the nearest large city. " : ""}
        {form.timezone && now ? `It is ${now.toLocaleTimeString("en-US", { timeZone: form.timezone, hour: "numeric", minute: "2-digit" })} there now. ` : ""}
        {suggested && suggested === form.timezone ? "Suggested from the location. Change it if the studio uses another one. " : ""}
        Bookings and reminders use it.
      </p>
      {error ? <p id="timezone-error" className="text-xs font-medium text-danger-fg">{error}</p> : null}
    </div>
  );
}

export function StudioStep({ heading, fixed, zones, origin, suggested, ...props }: FieldsProps & { fixed: boolean; zones: WizardZones; origin: string; suggested: string | null }) {
  const { form, set } = props;
  const country = isCountry(form.country) ? form.country : null;
  return (
    <>
      <StepTitle heading={heading} about={fixed ? "The studio exists already, so its name, link and timezone stay as they are. You can correct the owner." : "Who the studio is for. The owner gets one invitation at this email."}>Studio information</StepTitle>
      <h3 className={GROUP}>Owner</h3>
      <div className={GRID}>
        <Field {...props} field="ownerFirstName" label="First name" />
        <Field {...props} field="ownerLastName" label="Last name" />
        <Field {...props} field="ownerEmail" label="Email" type="email" inputMode="email" hint="The owner signs in with exactly this address." />
        <Field {...props} field="ownerPhone" label="Phone" type="tel" inputMode="tel" optional />
      </div>
      <h3 className={GROUP}>Studio</h3>
      {fixed ? (
        <AgreementRows rows={[
          { label: "Name", value: form.name }, { label: "Booking link", value: `${origin}/book/${form.slug}` },
          { label: "Place", value: country ? `${regionLabel(country, form.region)}, ${COUNTRY[country]}` : "" }, { label: "Timezone", value: zoneName(zones, form.timezone) },
        ]} />
      ) : (
        <div className={GRID}>
          <Field {...props} field="name" label="Studio name" />
          <Field {...props} field="slug" label="Booking link" hint={<LinkHint slug={form.slug.trim()} origin={origin} onUse={(slug) => set("slug", slug)} />} />
          <Field {...props} field="country" label="Business country" options={Object.entries(COUNTRY).map(([value, label]) => ({ value, label }))} hint="Sets the currency clients pay in. It cannot be changed here later." />
          {country ? <Field {...props} field="region" label={country === "CA" ? "Province or territory" : "State"} options={REGIONS[country].map(({ code, label }) => ({ value: code, label }))} /> : null}
          {country ? <ZonePicker {...props} zones={zones} country={country} suggested={suggested} /> : null}
          <Field {...props} field="address" label="Street address" optional wide autoComplete="off" hint="Where clients come to. This is not the booking link." />
        </div>
      )}
      <h3 className={GROUP}>For Hone</h3>
      <div className={GRID}>
        <Field {...props} field="expectedGoLive" label="Expected go-live date" type="date" optional />
        <Field {...props} field="acquisitionSource" label="Where they came from" optional placeholder="Referral, event, website" />
        <Field {...props} field="internalNotes" label="Internal notes" optional wide rows={3} hint="Only Hone sees this. It is never in the email." />
      </div>
      {fixed ? null : (
        <SwitchRow className="mt-4 border-t border-line pt-3" label="Guided setup" description="After the owner accepts, Hone leads them through services, hours and the booking page." checked={form.guidedSetup} onChange={(event) => set("guidedSetup", event.target.checked)} />
      )}
    </>
  );
}

export function PlanStep({ heading, locked, ...props }: FieldsProps & { locked: boolean }) {
  const { form, errors, set } = props;
  return (
    <>
      <StepTitle heading={heading} about={locked ? "This studio pays for this plan now. The owner can change it in Settings, Subscription." : "Both plans include all of Hone: calendar, booking page, charting, client records and reports. They differ in the size of the team."}>Subscription plan</StepTitle>
      <OptionGroup legend="Plan" hideLegend>
        {PLAN_KEYS.map((plan) => (
          <Option
            key={plan} kind="radio" name="plan" value={plan} checked={form.plan === plan} onChange={() => set("plan", plan)} label={PLANS[plan].label} disabled={locked && form.plan !== plan}
            description={<><span className="block text-sm tabular-nums text-fg">{planPriceLabel(plan)}</span>{teamLabel({ practitioners: PLANS[plan].practitionerLimit, receptionists: PLANS[plan].receptionistLimit })}</>}
          />
        ))}
      </OptionGroup>
      {errors.plan ? <p role="alert" className="mt-2 text-xs font-medium text-danger-fg">{errors.plan}</p> : null}
      {form.plan && !locked ? (
        <div className="mt-5 border-t border-line pt-3">
          <SwitchRow label="Different team size" description="For free access only. A plan with a price keeps its own team size." checked={form.customSeats} onChange={(event) => set("customSeats", event.target.checked)} />
          {form.customSeats ? (
            <div className={cx(GRID, "mt-2")}>
              <Field {...props} field="practitioners" label="Practitioners" inputMode="numeric" hint="The owner counts as one." />
              <Field {...props} field="receptionists" label="Receptionists" inputMode="numeric" />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Choice({ name, value, title, text, checked, disabled, onChoose, children }: { name: string; value: string; title: string; text: string; checked: boolean; disabled?: boolean; onChoose: () => void; children?: ReactNode }) {
  return (
    <div className={cx("rounded-lg border", checked ? "border-success-fg bg-success-surface/45" : "border-line bg-surface", !checked && !disabled && "hover:border-line-strong")}>
      <label className={cx("flex min-h-[4.625rem] items-center gap-3.5 px-[1.1875rem] py-2.5", disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
        <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={onChoose} aria-describedby={`${name}-${value}-text`} aria-labelledby={`${name}-${value}-title`}
          className={cx("size-5 shrink-0 cursor-[inherit] appearance-none rounded-full border-2 border-neutral-400 bg-surface checked:border-[0.375rem] checked:border-success-fg forced-colors:appearance-auto", FOCUS_RING)} />
        <span className="min-w-0"><span id={`${name}-${value}-title`} className="block text-base font-bold leading-6">{title}</span><span id={`${name}-${value}-text`} className="block text-sm leading-6 text-fg-muted">{text}</span></span>
      </label>
      {checked && children ? <div className="px-[1.1875rem] pb-3.5 sm:pl-[3.375rem]">{children}</div> : null}
    </div>
  );
}

function Pills<T extends string>({ legend, name, options, value, onChoose }: { legend: string; name: string; options: readonly (readonly [T, string])[]; value: string; onChoose: (value: T) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="pb-1.5 text-[0.8125rem] font-bold leading-5 text-fg-muted">{legend}</legend>
      <div className="flex flex-wrap gap-2.5">
        {options.map(([key, label]) => (
          <label key={key} className={cx(actionClass(value === key ? "dark" : "light", "px-5"), "min-w-[7.1875rem] sm:min-h-[2.375rem] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus-ring")}>
            <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChoose(key)} className="absolute inset-0 cursor-pointer appearance-none opacity-0" />{label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const FREE = [["complimentary", "Complimentary"], ["free_until", "Until a date"], ["grandfathered", "Grandfathered"]] as const;
const FREE_TEXT: Record<string, string> = { complimentary: "Full access with no end date.", grandfathered: "Keeps the free access of an earlier agreement with Hone." };
const SPANS = (Object.keys(DURATIONS) as Duration[]).map((key) => [key, DURATIONS[key].label] as const);

export function ArrangementStep({ heading, payable, subscriber, ...props }: FieldsProps & { payable: { standard: boolean; dollar: boolean }; subscriber: boolean }) {
  const { form, errors, set } = props;
  const plan = parsePlanKey(form.plan);
  const list = plan ? planAmountLabel(plan) + " per month" : "The price of the plan";
  const isFree = FREE.some(([key]) => key === form.arrangement);
  return (
    <>
      <StepTitle heading={heading}>What will this studio pay?</StepTitle>
      {payable.standard && payable.dollar ? null : <p className="mb-3 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg">{payable.standard ? "The checkout cannot charge the $1 price yet, so it cannot be offered." : "Owners cannot pay by card on this site yet, so only free access can be offered."}</p>}
      {subscriber ? <p className="mb-3 text-sm text-fg-muted">This studio pays by card now. To make it free, cancel the subscription first.</p> : null}
      <div role="radiogroup" aria-labelledby="step-title" className="grid gap-[0.6875rem]">
        <Choice name="pays" value="standard" title="Standard price" text={list} checked={form.arrangement === "standard"} disabled={!payable.standard} onChoose={() => set("arrangement", "standard")} />
        <Choice name="pays" value="one_dollar" title="$1 per month" text="Choose how long this price lasts." checked={form.arrangement === "one_dollar"} disabled={!payable.dollar} onChoose={() => set("arrangement", "one_dollar")}>
          <Pills legend="Duration" name="duration" options={SPANS} value={form.duration} onChoose={(key) => set("duration", key)} />
          <p className="pt-3 text-sm leading-6 text-success-fg">{form.duration === "1" ? `Then ${list}, from the second payment.` : form.duration === "3" ? `Then ${list}, from the fourth payment.` : form.duration === "ongoing" ? "Renews at $1 until cancelled." : null}</p>
          {errors.duration ? <p role="alert" className="text-xs font-medium text-danger-fg">{errors.duration}</p> : null}
        </Choice>
        <Choice name="pays" value="free" title="Free access" text="Complimentary, free until a date or grandfathered" checked={isFree} disabled={subscriber} onChoose={() => set("arrangement", "complimentary")}>
          <Pills legend="Kind" name="arrangement" options={FREE} value={form.arrangement} onChoose={(key) => set("arrangement", key)} />
          {form.arrangement === "free_until" ? (
            <div className={cx(GRID, "mt-3")}>
              <Field {...props} field="freeThrough" label="Last free day" type="date" hint="In the studio's own timezone. You can extend it later." />
              <FreeDays timezone={form.timezone} onDay={(day) => set("freeThrough", day)} />
            </div>
          ) : <p className="pt-3 text-sm leading-6 text-success-fg">{FREE_TEXT[form.arrangement]}</p>}
        </Choice>
        <Choice name="pays" value="internal" title="Internal demo" text="For Hone's test studios" checked={form.arrangement === "internal"} disabled={subscriber} onChoose={() => set("arrangement", "internal")} />
      </div>
      {errors.arrangement ? <p id="arrangement-error" role="alert" className="mt-3 text-sm font-medium text-danger-fg">{errors.arrangement}</p> : null}
    </>
  );
}

function FreeDays({ timezone, onDay }: { timezone: string; onDay: (day: string) => void }) {
  const [days, setDays] = useState("");
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      Or a number of days
      <input inputMode="numeric" value={days} maxLength={4} className={fieldControlClass()} onChange={(event) => {
        setDays(event.target.value);
        const day = lastFreeDay(event.target.value.trim(), timezone, new Date());
        if (day) onDay(day);
      }} />
      <span className="text-xs font-normal text-fg-muted">Counted from tomorrow. It fills in the last free day.</span>
    </label>
  );
}

export function PaymentStep({ heading, form, reader }: Heading & { form: StudioForm; reader: OfferReader }) {
  const paid = isPaid(form.arrangement);
  const invited = reader === "new";
  const rows = paid
    ? reader === "subscriber"
      ? [
        { label: "Payment method", value: "The card on file" },
        { label: "The owner", value: "Reads the new offer in Settings, Subscription, and accepts it" },
        { label: "Then", value: "The next renewal uses the new price" },
      ]
      : [
        { label: "Payment method", value: "Card, on a Stripe page. Hone never sees the card number" },
        { label: "The owner", value: invited ? "Signs in, reads the agreement, and accepts it with the Terms and Privacy Policy" : "Reads the new offer in Settings, Subscription, and accepts it" },
        { label: "Then", value: "Sees the price with tax, gives permission for monthly charges and adds the card" },
        { label: "Opens", value: invited ? "When the first payment goes through" : "The studio stays open. New bookings and charts pause if it is not paid within 7 days" },
        { label: "If the card fails", value: "Nothing is charged, and the owner can try again from the same page" },
      ]
    : [
      { label: "Payment method", value: "Not required" },
      { label: "The owner", value: invited ? "Signs in, reads the agreement, and accepts it with the Terms and Privacy Policy" : "Reads the new offer in Settings, Subscription, and accepts it" },
      { label: "Then", value: invited ? "The studio opens at once" : "The new terms apply at once" },
    ];
  return (
    <>
      <StepTitle heading={heading} about={invited ? "What the owner does before the studio opens." : "Nothing changes until the owner accepts."}>Payment and activation</StepTitle>
      <AgreementRows rows={rows} />
      {invited ? <p className="mt-4 text-sm leading-6 text-fg-muted">The invitation works for {INVITATION_DAYS} days. After that, or if it is lost, you can send a new one from the studio page. You can withdraw it at any time before the owner accepts.</p> : null}
    </>
  );
}

function ReviewPart({ title, onEdit, children }: { title: string; onEdit: () => void; children: ReactNode }) {
  return (
    <section className="mt-6 first-of-type:mt-0">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="text-base font-bold">{title}</h3>
        <button type="button" onClick={onEdit} aria-label={"Edit " + title.toLowerCase()} className={cx("min-h-[44px] cursor-pointer rounded-sm px-2 text-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Edit</button>
      </div>
      {children}
    </section>
  );
}

type ReviewProps = Heading & { form: StudioForm; zones: WizardZones; studioId: string; origin: string; planPage: boolean; frontDesk: FrontDeskState; fixed: boolean; reader: OfferReader; clientFee: ClientFee; go: (step: number) => void; reason: string; setReason: (reason: string) => void; reasonError: string | null };
export function ReviewStep({ form, zones, studioId, origin, planPage, frontDesk, fixed, reader, clientFee, go, heading, reason, setReason, reasonError }: ReviewProps) {
  const invited = reader === "new";
  const parsed = useMemo(() => {
    if (!invited) { const own = parseOffer(form, form.timezone, new Date()); return own.ok ? { offer: own.offer, details: null } : null; }
    const all = parseStudioForm(form, new Date());
    return all.ok ? all.value : null;
  }, [form, invited]);
  if (!parsed) return <StepTitle heading={heading} about="Go back and complete the marked answers.">Something is missing</StepTitle>;
  const { details, offer } = parsed;
  const statement = buildStatement(offer, planPage, reader, clientFee);
  const terms = (
    <>
      <AgreementRows rows={[...statement.rows, { label: "Activation", value: details ? `The owner signs in with ${details.owner_email} and accepts within ${INVITATION_DAYS} days` : "The owner accepts in Settings, Subscription" }]} />
      <ul className="mt-3 flex flex-col gap-2 text-sm text-fg-muted">{statement.sentences.map((sentence) => <li key={sentence}>{sentence}</li>)}</ul>
      <div className="mt-3 empty:hidden"><FrontDeskNote state={frontDesk} receptionists={offer.receptionists} created={fixed} /></div>
    </>
  );
  if (!details) {
    return (
      <>
        <StepTitle heading={heading} about="The owner reads the same words in Hone before accepting. No email is sent, so tell the owner yourself.">Review and offer</StepTitle>
        <ReviewPart title="Agreement" onEdit={() => go(2)}>{terms}</ReviewPart>
        <label className="mt-6 block text-sm font-medium">Why
          <input id="reason" value={reason} maxLength={500} aria-invalid={reasonError ? true : undefined} aria-describedby="reason-about" onChange={(event) => setReason(event.target.value)} className={cx(fieldControlClass(), "mt-1.5 font-normal")} />
        </label>
        <p id="reason-about" className={cx("mt-1.5 text-xs", reasonError ? "font-medium text-danger-fg" : "text-fg-muted")}>{reasonError ?? "Only Hone sees this."}</p>
      </>
    );
  }
  const email = buildStudioInvitationEmail({ studioId, studioName: details.name, ownerFirstName: details.owner_first_name, statement, origin });
  const studio = [
    { label: "Studio", value: details.name },
    { label: "Owner", value: `${details.owner_first_name} ${details.owner_last_name}, ${details.owner_email}${details.owner_phone ? ", " + details.owner_phone : ""}` },
    { label: "Booking link", value: `${origin}/book/${details.slug}` },
    { label: "Place", value: [details.address, regionLabel(details.business_country, details.region), COUNTRY[details.business_country]].filter(Boolean).join(", ") },
    { label: "Timezone", value: zoneName(zones, details.timezone) },
    ...(details.expected_go_live ? [{ label: "Go-live", value: longDate(details.expected_go_live) }] : []),
    ...(details.internal_notes ? [{ label: "Internal notes", value: details.internal_notes }] : []),
  ];
  return (
    <>
      <StepTitle heading={heading} about="This is the complete agreement. The owner reads the same words in the email and before accepting.">Review and send</StepTitle>
      <ReviewPart title="Studio and owner" onEdit={() => go(0)}><AgreementRows rows={studio} /></ReviewPart>
      <ReviewPart title="Agreement" onEdit={() => go(2)}>{terms}</ReviewPart>
      <details className="mt-6">
        <summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm text-sm font-bold text-success-fg", FOCUS_RING)}>See the invitation email</summary>
        <EmailPreview title="Invitation email" to={details.owner_email} email={email} />
      </details>
    </>
  );
}
