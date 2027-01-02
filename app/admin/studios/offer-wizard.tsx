"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { cx, FOCUS_RING, UI_TRANSITION } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { Option, OptionGroup } from "@/components/ui/option";
import { SwitchRow } from "@/components/ui/switch";
import {
  ARRANGEMENT_KEYS, ARRANGEMENTS, INVITATION_DAYS, lastFreeDay, LATER_ARRANGEMENTS, parseStudioForm, planSeats, STEPS, stepOf, suggestSlug,
  type FieldErrors, type StudioField, type StudioForm,
  CHECKOUT_OPEN,
} from "@/lib/commercial/offer";
import { REGIONS, regionLabel } from "@/lib/commercial/regions";
import { FrontDeskNote, type FrontDeskState } from "./front-desk-note";
import { buildStatement, longDate, teamLabel, type ClientFee } from "@/lib/commercial/statement";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";
import { PLAN_KEYS, PLANS, planPriceLabel } from "@/lib/subscriptions/plans";
import { EmailPreview } from "./email-preview";
import { reviseOfferAction } from "./[id]/agreement-actions";
import { AgreementRows } from "@/components/agreement-rows";
import { ZONE_HOLD_MESSAGE, explainsZoneHold } from "@/lib/studios/zone-hold";
import { createStudioAction, saveStudioDraftAction } from "./new/actions";

export type WizardMode = { kind: "create"; draftId: string; revision: number } | { kind: "revise"; studioId: string; base: string };

const REVIEW = STEPS.length - 1;
const COUNTRY = { CA: "Canada, clients pay in CAD", US: "United States, clients pay in USD" } as const;
const isCountry = (value: string): value is keyof typeof COUNTRY => value in COUNTRY;
const FAILED = "That did not work. Nothing was changed. Try again.";
const OTHER_TAB = "This was changed in another tab. Reload the page to see the newest version.";

// Constraint: named on the server, because browsers and Node name some zones differently.
export type WizardZones = Record<keyof typeof COUNTRY, { value: string; label: string }[]>;
const zoneName = (zones: WizardZones, zone: string) => [...zones.CA, ...zones.US].find((z) => z.value === zone)?.label ?? zone;

export function OfferWizard({ mode, initial, origin, zones, planPage, frontDesk, clientFee = "after_acceptance" }: { mode: WizardMode; initial: StudioForm; origin: string; zones: WizardZones; planPage: boolean; frontDesk: FrontDeskState; clientFee?: ClientFee }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [revision, setRevision] = useState(mode.kind === "create" ? mode.revision : 0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"draft" | "send" | "quiet" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [second, setSecond] = useState<{ send: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const slugTyped = useRef(initial.slug !== "" && initial.slug !== suggestSlug(initial.name));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const revise = mode.kind === "revise";
  const studioId = revise ? mode.studioId : mode.draftId;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = false;
  }, [step]);

  function set<K extends StudioField>(field: K, value: StudioForm[K]) {
    setForm((old) => {
      const next = { ...old, [field]: value };
      if (field === "name" && !slugTyped.current) next.slug = suggestSlug(String(value));
      if (field === "country") Object.assign(next, { region: "", timezone: "" });
      if (field === "customSeats" && value === true) {
        const seats = planSeats({ ...old, customSeats: false });
        if (seats) Object.assign(next, { practitioners: String(seats.practitioners), receptionists: String(seats.receptionists) });
      }
      return next;
    });
    if (field === "slug") slugTyped.current = true;
    setDirty(true);
    setNotice(null);
    setErrors((old) => ({ ...old, [field]: undefined, ...(field === "name" ? { slug: undefined } : {}) }));
  }

  function showErrors(found: FieldErrors) {
    setErrors(found);
    const first = (Object.keys(found) as StudioField[]).sort((a, b) => stepOf(a) - stepOf(b))[0];
    if (!first) return;
    setStep(stepOf(first));
    requestAnimationFrame(() => (document.getElementById(first) ?? document.querySelector<HTMLElement>(`[name="${first}"]`))?.focus());
  }

  function go(target: number) {
    const parsed = target > step ? parseStudioForm(form, new Date()) : null;
    if (parsed && !parsed.ok) {
      const before = Object.fromEntries(Object.entries(parsed.errors).filter(([field]) => stepOf(field as StudioField) < target)) as FieldErrors;
      if (Object.keys(before).length > 0) return showErrors(before);
    }
    moved.current = true;
    setErrors({});
    setStep(target);
  }

  async function run(what: "draft" | "send" | "quiet", work: () => Promise<void>) {
    if (busy) return;
    setBusy(what);
    setNotice(null);
    try {
      await work();
    } catch {
      setNotice({ tone: "error", text: "No answer from Hone. Check your connection and try again. A second try never creates a second studio." });
    }
    setBusy(null);
  }

  const saveDraft = () =>
    run("draft", async () => {
      const result = await saveStudioDraftAction(studioId, revision, form);
      if (result.status === "saved") {
        setRevision(result.revision);
        setDirty(false);
        window.history.replaceState(null, "", `/admin/studios/new?draft=${studioId}`);
        return setNotice({ tone: "ok", text: "Draft saved. No studio was created and no email was sent." });
      }
      if (result.status === "created") return leaveTo(`/admin/studios/${studioId}`);
      const text = result.status === "changed" ? OTHER_TAB : result.status === "discarded" ? "This draft was discarded. Start a new one." : FAILED;
      setNotice({ tone: "error", text });
    });

  function leaveTo(path: string) {
    setDirty(false);
    router.push(path);
  }

  const submit = (send: boolean, secondStudio: boolean) =>
    run(send ? "send" : "quiet", async () => {
      setSecond(null);
      const result = mode.kind === "create"
        ? await createStudioAction({ draftId: mode.draftId, revision, form, send, secondStudio })
        : await reviseOfferAction({ studioId: mode.studioId, base: mode.base, form, send, secondStudio });
      if ("revision" in result && typeof result.revision === "number") setRevision(result.revision);
      switch (result.status) {
        case "created":
        case "revised":
        case "already_created":
          return leaveTo(`/admin/studios/${studioId}`);
        case "invalid":
          return showErrors(result.errors);
        case "needs_confirmation":
          return setSecond({ send });
        case "checkout_open":
          return setNotice({ tone: "error", text: CHECKOUT_OPEN });
        case "changed":
          return setNotice({ tone: "error", text: OTHER_TAB });
        case "discarded":
          return setNotice({ tone: "error", text: "This draft was discarded. Start a new one." });
        case "has_owner":
          return setNotice({ tone: "error", text: "The owner has already accepted. Open the studio to see the agreement." });
        default:
          return setNotice({ tone: "error", text: FAILED });
      }
    });

  const fieldProps = { form, errors, set };
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <ol className="flex flex-wrap gap-1" aria-label="Steps">
        {STEPS.map((item, index) => (
          <li key={item.key} className="flex-1 basis-0">
            <button
              type="button"
              aria-current={index === step ? "step" : undefined}
              onClick={() => go(index)}
              className={cx(
                "flex min-h-[44px] w-full cursor-pointer flex-col justify-end gap-1.5 rounded-md px-1 pb-1 text-left text-xs",
                index === step ? "text-fg" : "text-fg-muted hover:text-fg", UI_TRANSITION, FOCUS_RING,
              )}
            >
              <span className={index === step ? "" : "max-sm:sr-only"}>{item.label}</span>
              <span aria-hidden="true" className={cx("h-0.5 w-full rounded-full", index <= step ? "bg-accent" : "bg-line", UI_TRANSITION)} />
            </button>
          </li>
        ))}
      </ol>

      <section aria-labelledby="step-title" className="rounded-lg border border-line bg-surface px-4 py-5 sm:px-6">
        {step === 0 && <StudioStep {...fieldProps} zones={zones} revise={revise} heading={heading} />}
        {step === 1 && <PlanStep {...fieldProps} heading={heading} />}
        {step === 2 && <ArrangementStep {...fieldProps} heading={heading} />}
        {step === 3 && <PaymentStep heading={heading} />}
        {step === REVIEW && <ReviewStep form={form} zones={zones} studioId={studioId} origin={origin} planPage={planPage} frontDesk={frontDesk} clientFee={clientFee} revise={revise} go={go} heading={heading} />}
      </section>

      {notice ? (
        <p role={notice.tone === "error" ? "alert" : "status"} className={cx("rounded-md px-3 py-2 text-sm", notice.tone === "error" ? "bg-danger-surface text-danger-fg" : "bg-success-surface text-success-fg")}>{notice.text}</p>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:flex-wrap sm:items-center">
        {step === REVIEW ? (
          <>
            <Button variant="primary" pending={busy === "send"} disabled={busy !== null} onClick={() => submit(true, false)}>
              {revise ? "Save and send invitation" : "Create studio and send invitation"}
            </Button>
            <Button pending={busy === "quiet"} disabled={busy !== null} onClick={() => submit(false, false)}>
              {revise ? "Save without sending" : "Create without sending"}
            </Button>
          </>
        ) : (
          <Button variant="primary" disabled={busy !== null} onClick={() => go(step + 1)}>Continue</Button>
        )}
        {revise ? null : <Button pending={busy === "draft"} disabled={busy !== null} onClick={saveDraft}>Save draft</Button>}
        {step > 0 ? <Button variant="quiet" disabled={busy !== null} onClick={() => go(step === REVIEW ? 0 : step - 1)}>{step === REVIEW ? "Edit before sending" : "Back"}</Button> : null}
        <Button variant="quiet" className="sm:mr-auto" disabled={busy !== null} onClick={() => (dirty ? setLeaving(true) : leaveTo(revise ? `/admin/studios/${studioId}` : "/admin/onboarding"))}>Cancel</Button>
      </div>

      <ConfirmDialog
        open={second !== null}
        title="This person already has a studio"
        description={`${form.ownerEmail.trim()} already owns a studio, has an open invitation or has paid for one. Go on only when they want one more.`}
        confirmLabel="Create one more"
        onConfirm={() => second && submit(second.send, true)}
        onCancel={() => setSecond(null)}
      />
      <ConfirmDialog
        open={leaving}
        title="Leave without saving?"
        description="Your last changes are not saved."
        confirmLabel="Leave"
        cancelLabel="Stay"
        tone="danger"
        onConfirm={() => leaveTo(revise ? `/admin/studios/${studioId}` : "/admin/onboarding")}
        onCancel={() => setLeaving(false)}
      />
    </div>
  );
}

type Heading = { heading: React.RefObject<HTMLHeadingElement | null> };
type FieldsProps = Heading & { form: StudioForm; errors: FieldErrors; set: <K extends StudioField>(field: K, value: StudioForm[K]) => void };

function StepTitle({ heading, children, about }: Heading & { children: ReactNode; about: ReactNode }) {
  return (
    <header className="mb-5">
      <h2 id="step-title" ref={heading} tabIndex={-1} className="text-lg font-semibold tracking-tight outline-hidden">{children}</h2>
      <p className="mt-1 max-w-[60ch] text-sm text-fg-muted">{about}</p>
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
      {hint ? <p id={`${field}-hint`} className="text-xs text-fg-muted">{hint}</p> : null}
      {error ? <p id={`${field}-error`} className="text-xs font-medium text-danger-fg">{error}</p> : null}
    </div>
  );
}

const GRID = "grid gap-x-4 gap-y-4 sm:grid-cols-2";
const GROUP = "mb-3 mt-6 text-sm font-semibold first:mt-0";

function StudioStep({ heading, revise, zones, ...props }: FieldsProps & { revise: boolean; zones: WizardZones }) {
  const { form, set } = props;
  const country = isCountry(form.country) ? form.country : null;
  const listed = country ? zones[country] : [];
  const zoneOptions = form.timezone && !listed.some((zone) => zone.value === form.timezone) ? [...listed, { value: form.timezone, label: form.timezone }] : listed;
  return (
    <>
      <StepTitle heading={heading} about={revise ? "The studio exists already, so its name, address and timezone stay as they are. You can correct the owner." : "Who the studio is for. The owner gets one invitation at this email."}>Studio information</StepTitle>
      <h3 className={GROUP}>Owner</h3>
      <div className={GRID}>
        <Field {...props} field="ownerFirstName" label="First name" />
        <Field {...props} field="ownerLastName" label="Last name" />
        <Field {...props} field="ownerEmail" label="Email" type="email" inputMode="email" hint="The owner signs in with exactly this address." />
        <Field {...props} field="ownerPhone" label="Phone" type="tel" inputMode="tel" optional />
      </div>
      <h3 className={GROUP}>Studio</h3>
      {revise ? (
        <AgreementRows rows={[
          { label: "Name", value: form.name }, { label: "Booking page", value: `/book/${form.slug}` },
          { label: "Place", value: country ? `${regionLabel(country, form.region)}, ${COUNTRY[country]}` : "" }, { label: "Timezone", value: zoneName(zones, form.timezone) },
        ]} />
      ) : (
        <div className={GRID}>
          <Field {...props} field="name" label="Studio name" />
          <Field {...props} field="slug" label="Booking address" hint={<>Clients book at <span className="break-all font-mono">/book/{form.slug || "studio-name"}</span></>} />
          <Field {...props} field="country" label="Business country" options={Object.entries(COUNTRY).map(([value, label]) => ({ value, label }))} hint="Sets the currency clients pay in. It cannot be changed here later." />
          {country ? (
            <>
              <Field {...props} field="region" label={country === "CA" ? "Province or territory" : "State"} options={REGIONS[country].map(({ code, label }) => ({ value: code, label }))} />
              <Field {...props} field="address" label="Business address" optional />
              <Field {...props} field="timezone" label="Timezone" options={zoneOptions} hint={explainsZoneHold(listed.map((zone) => zone.value)) ? ZONE_HOLD_MESSAGE : "Bookings and reminders use it."} />
            </>
          ) : null}
        </div>
      )}
      <h3 className={GROUP}>For Hone</h3>
      <div className={GRID}>
        <Field {...props} field="expectedGoLive" label="Expected go-live date" type="date" optional />
        <Field {...props} field="acquisitionSource" label="Where they came from" optional placeholder="Referral, event, website" />
        <Field {...props} field="internalNotes" label="Internal notes" optional wide rows={3} hint="Only Hone sees this. It is never in the email." />
      </div>
      {revise ? null : (
        <SwitchRow className="mt-4 border-t border-line pt-3" label="Guided setup" description="After the owner accepts, Hone leads them through services, hours and the booking page." checked={form.guidedSetup} onChange={(event) => set("guidedSetup", event.target.checked)} />
      )}
    </>
  );
}

function PlanStep({ heading, ...props }: FieldsProps) {
  const { form, errors, set } = props;
  return (
    <>
      <StepTitle heading={heading} about="Both plans include all of Hone: calendar, booking page, charting, client records and reports. They differ in the size of the team.">Subscription plan</StepTitle>
      <OptionGroup legend="Plan" hideLegend>
        {PLAN_KEYS.map((plan) => (
          <Option
            key={plan} kind="radio" name="plan" value={plan} checked={form.plan === plan} onChange={() => set("plan", plan)} label={PLANS[plan].label}
            description={<><span className="block text-sm tabular-nums text-fg">{planPriceLabel(plan)}</span>{teamLabel({ practitioners: PLANS[plan].practitionerLimit, receptionists: PLANS[plan].receptionistLimit })}</>}
          />
        ))}
      </OptionGroup>
      {errors.plan ? <p role="alert" className="mt-2 text-xs font-medium text-danger-fg">{errors.plan}</p> : null}
      {form.plan ? (
        <div className="mt-5 border-t border-line pt-3">
          <SwitchRow label="Different team size" description="Changes how many people fit. The plan's price stays the same." checked={form.customSeats} onChange={(event) => set("customSeats", event.target.checked)} />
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

function ArrangementStep({ heading, ...props }: FieldsProps) {
  const { form, errors, set } = props;
  return (
    <>
      <StepTitle heading={heading} about="What you agreed with the owner.">Commercial arrangement</StepTitle>
      <OptionGroup legend="Arrangement" hideLegend>
        {ARRANGEMENT_KEYS.map((key) => (
          <Option key={key} kind="radio" name="arrangement" value={key} checked={form.arrangement === key} onChange={() => set("arrangement", key)} label={ARRANGEMENTS[key].label} description={ARRANGEMENTS[key].hint} />
        ))}
      </OptionGroup>
      {errors.arrangement ? <p role="alert" className="mt-2 text-xs font-medium text-danger-fg">{errors.arrangement}</p> : null}
      {form.arrangement === "free_until" ? (
        <div className={cx(GRID, "mt-5")}>
          <Field {...props} field="freeThrough" label="Last free day" type="date" hint="In the studio's own timezone. You can extend it later." />
          <FreeDays timezone={form.timezone} onDay={(day) => set("freeThrough", day)} />
        </div>
      ) : null}
      <p className="mt-5 border-t border-line pt-3 text-xs text-fg-muted">Not available yet: {LATER_ARRANGEMENTS}.</p>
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

function PaymentStep({ heading }: Heading) {
  return (
    <>
      <StepTitle heading={heading} about="What the owner does before the studio opens.">Payment and activation</StepTitle>
      <AgreementRows rows={[
        { label: "Payment method", value: "Not required" },
        { label: "The owner", value: "Signs in, reads the agreement, and accepts it with the Terms and Privacy Policy" },
        { label: "Then", value: "The studio opens at once" },
      ]} />
    </>
  );
}

function ReviewPart({ title, onEdit, children }: { title: string; onEdit: () => void; children: ReactNode }) {
  return (
    <section className="mt-6 first-of-type:mt-0">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        <Button variant="quiet" size="sm" onClick={onEdit} aria-label={"Edit " + title.toLowerCase()}>Edit</Button>
      </div>
      {children}
    </section>
  );
}

function ReviewStep({ form, zones, studioId, origin, planPage, frontDesk, clientFee, revise, go, heading }: Heading & { form: StudioForm; zones: WizardZones; studioId: string; origin: string; planPage: boolean; frontDesk: FrontDeskState; clientFee: ClientFee; revise: boolean; go: (step: number) => void }) {
  const parsed = useMemo(() => parseStudioForm(form, new Date()), [form]);
  if (!parsed.ok) return <StepTitle heading={heading} about="Go back and complete the marked answers.">Something is missing</StepTitle>;
  const { details, offer } = parsed.value;
  const statement = buildStatement(offer, planPage, clientFee);
  const email = buildStudioInvitationEmail({ studioId, studioName: details.name, ownerFirstName: details.owner_first_name, statement, origin });
  const studio = [
    { label: "Studio", value: details.name },
    { label: "Owner", value: `${details.owner_first_name} ${details.owner_last_name}, ${details.owner_email}${details.owner_phone ? ", " + details.owner_phone : ""}` },
    { label: "Booking page", value: `/book/${details.slug}` },
    { label: "Place", value: [details.address, regionLabel(details.business_country, details.region), COUNTRY[details.business_country]].filter(Boolean).join(", ") },
    { label: "Timezone", value: zoneName(zones, details.timezone) },
    ...(details.expected_go_live ? [{ label: "Go-live", value: longDate(details.expected_go_live) }] : []),
    ...(details.internal_notes ? [{ label: "Internal notes", value: details.internal_notes }] : []),
  ];
  return (
    <>
      <StepTitle heading={heading} about="This is the complete agreement. The owner reads the same words in the email and before accepting.">Review and send</StepTitle>
      <ReviewPart title="Studio and owner" onEdit={() => go(0)}><AgreementRows rows={studio} /></ReviewPart>
      <ReviewPart title="Agreement" onEdit={() => go(1)}>
        <AgreementRows rows={[...statement.rows, { label: "Activation", value: `The owner signs in with ${details.owner_email} and accepts within ${INVITATION_DAYS} days` }]} />
        <ul className="mt-3 flex flex-col gap-2 text-sm text-fg-muted">{statement.sentences.map((sentence) => <li key={sentence}>{sentence}</li>)}</ul>
        <div className="mt-3 empty:hidden"><FrontDeskNote state={frontDesk} receptionists={offer.receptionists} created={revise} /></div>
      </ReviewPart>
      <div className="mt-6"><EmailPreview title="Invitation email" to={details.owner_email} email={email} /></div>
    </>
  );
}
