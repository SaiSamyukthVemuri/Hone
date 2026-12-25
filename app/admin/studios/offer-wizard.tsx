"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { actionClass, AdminHeader } from "@/components/admin/kit";
import { cx, FOCUS_RING } from "@/components/ui/control-base";
import { CHECKOUT_OPEN, isPaid, parseOffer, parseStudioForm, planSeats, STEPS, stepOf, suggestSlug, type FieldErrors, type StudioField, type StudioForm } from "@/lib/commercial/offer";
import { suggestedZone } from "@/lib/commercial/region-zones";
import { teamLabel, type ClientFee, type OfferReader } from "@/lib/commercial/statement";
import { matchListedTimezone } from "@/lib/studios/studio-timezone";
import { parsePlanKey, PLANS } from "@/lib/subscriptions/plans";
import { offerToCurrentOwnerAction, reviseOfferAction, type CurrentOfferResult } from "./[id]/agreement-actions";
import type { FrontDeskState } from "./front-desk-note";
import { createStudioAction, saveStudioDraftAction } from "./new/actions";
import { ArrangementStep, isCountry, PaymentStep, PlanStep, ReviewStep, StudioStep, type WizardZones } from "./offer-steps";
import { OwnerPreview } from "./owner-preview";

export type { WizardZones };
export type WizardMode =
  | { kind: "create"; draftId: string; revision: number }
  | { kind: "revise"; studioId: string; base: string }
  | { kind: "current"; studioId: string; subscriber: boolean };

const REVIEW = STEPS.length - 1;
const FAILED = "That did not work. Nothing was changed. Try again.";
const OTHER_TAB = "This was changed in another tab. Reload the page to see the newest version.";
const REFUSED: Record<Exclude<CurrentOfferResult["status"], "invalid" | "reason" | "offered">, string> = {
  no_owner: "This studio has no active owner who could accept an offer.",
  closed: "This studio is suspended or archived. Give access back before you make an offer.",
  access_ending: "The end of the free access was announced. Withdraw that notice first.",
  running_subscription: "This studio pays by card now. Cancel the subscription before you make it free.",
  other_plan: "This studio has or had the other plan by card, and only that plan can start again. Choose its plan here.",
  same: "This is the price the studio pays already.",
  not_here: "The price of a running subscription can be changed in Stripe test mode only for now.",
  failed: FAILED,
};

type Props = { mode: WizardMode; title: string; initial: StudioForm; origin: string; zones: WizardZones; planPage: boolean; payable: { standard: boolean; dollar: boolean }; frontDesk: FrontDeskState; clientFee?: ClientFee };

export function OfferWizard({ mode, title, initial, origin, zones, planPage, payable, frontDesk, clientFee = "after_acceptance" }: Props) {
  const router = useRouter();
  const current = mode.kind === "current";
  const first = current ? 1 : 0;
  const reader: OfferReader = !current ? "new" : mode.subscriber ? "subscriber" : "current";
  const studioId = mode.kind === "create" ? mode.draftId : mode.studioId;
  const home = mode.kind === "create" ? "/admin/onboarding" : `/admin/studios/${studioId}`;
  const listedZone = (form: StudioForm) => {
    const zone = isCountry(form.country) ? suggestedZone(form.country, form.region) : null;
    return zone && matchListedTimezone(zone, zones.all.map((z) => z.value));
  };

  const [form, setForm] = useState(initial);
  const [step, setStep] = useState<number>(first);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [revision, setRevision] = useState(mode.kind === "create" ? mode.revision : 0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"draft" | "send" | "quiet" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [second, setSecond] = useState<{ send: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const slugTyped = useRef(initial.slug !== "" && initial.slug !== suggestSlug(initial.name));
  const zoneChosen = useRef(initial.timezone !== "" && initial.timezone !== listedZone(initial));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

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
    if (field === "slug") slugTyped.current = value !== "";
    if (field === "timezone") zoneChosen.current = true;
    if (field === "country") zoneChosen.current = false;
    const suggestLink = !slugTyped.current, suggestZone = !zoneChosen.current;
    setForm((old) => {
      const next = { ...old, [field]: value };
      if (field === "name" && suggestLink) next.slug = suggestSlug(String(value));
      if (field === "country") Object.assign(next, { region: "", timezone: "" });
      if (field === "region" && suggestZone) next.timezone = listedZone(next) ?? "";
      if ((field === "plan" && value !== old.plan) || (field === "arrangement" && isPaid(String(value)))) next.customSeats = false;
      if (field === "arrangement" && value === "one_dollar") next.duration ||= "ongoing";
      if (field === "customSeats" && value === true) {
        const seats = planSeats({ ...old, customSeats: false });
        if (seats) Object.assign(next, { practitioners: String(seats.practitioners), receptionists: String(seats.receptionists) });
      }
      return next;
    });
    setDirty(true);
    setNotice(null);
    setErrors((old) => ({ ...old, [field]: undefined, ...(field === "name" ? { slug: undefined } : {}), ...(field === "region" ? { timezone: undefined } : {}) }));
  }

  const problems = (): FieldErrors => {
    const parsed = current ? parseOffer(form, form.timezone, new Date()) : parseStudioForm(form, new Date());
    return parsed.ok ? {} : parsed.errors;
  };

  function showErrors(found: FieldErrors) {
    setErrors(found);
    const missing = (Object.keys(found) as StudioField[]).sort((a, b) => stepOf(a) - stepOf(b))[0];
    if (!missing) return;
    setStep(stepOf(missing));
    requestAnimationFrame(() => (document.getElementById(missing) ?? document.querySelector<HTMLElement>(`[name="${missing}"]`) ?? document.querySelector<HTMLElement>('[name="pays"]:not(:disabled)'))?.focus());
  }

  function go(target: number) {
    if (busy) return;
    if (target > step) {
      const before = Object.fromEntries(Object.entries(problems()).filter(([field]) => stepOf(field as StudioField) < target)) as FieldErrors;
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
      setNotice({ tone: "error", text: `No answer from Hone. Check your connection and try again. A second try never creates a second ${current ? "offer" : "studio"}.` });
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

  const offer = () =>
    run("send", async () => {
      if (!reason.trim()) { setReasonError("Write down why."); return document.getElementById("reason")?.focus(); }
      const result = await offerToCurrentOwnerAction({ studioId, form, reason });
      if (result.status === "offered") return leaveTo(home);
      if (result.status === "invalid") return showErrors(result.errors);
      if (result.status === "reason") return setReasonError("Write down why, in 500 characters at most.");
      setNotice({ tone: "error", text: REFUSED[result.status] });
    });

  const submit = (send: boolean, secondStudio: boolean) =>
    run(send ? "send" : "quiet", async () => {
      if (mode.kind === "current") return;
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

  const fieldProps = { form, errors, set, heading };
  const plan = parsePlanKey(form.plan);
  const seats = planSeats(form);
  const light = cx(actionClass("light", "px-[2.125rem]"), "disabled:cursor-default disabled:opacity-60");
  const dark = cx(actionClass("dark", "px-7"), "disabled:cursor-default disabled:opacity-60");
  const main = mode.kind === "create" ? "Create studio and send invitation" : mode.kind === "revise" ? "Save and send invitation" : "Make this offer";
  return (
    <>
      <AdminHeader title={title} facts={[form.name.trim() || "No name yet", plan ? PLANS[plan].label + " plan" : "No plan yet", ...(seats ? [teamLabel(seats).replace(", ", " and ")] : [])]} />
      <ol className="mt-[1.625rem] flex gap-[0.8125rem]" aria-label="Steps">
        {STEPS.slice(first).map((item, i) => {
          const index = i + first;
          const here = index === step;
          return (
            <li key={item.key} className={cx("min-w-0 flex-1 basis-0", here && "max-sm:grow-3")}>
              <button type="button" aria-current={here ? "step" : undefined} onClick={() => go(index)}
                className={cx("flex min-h-[44px] w-full cursor-pointer items-end gap-3 border-b-[3px] pb-1.5 text-left text-[0.9375rem] leading-6 sm:min-h-9", FOCUS_RING,
                  here ? "border-fg font-bold" : index < step ? "border-[#0fa578]" : "border-line-strong/60 text-fg-muted hover:text-fg")}>
                <span>{i + 1}</span><span className={cx("min-w-0 truncate", !here && "max-sm:sr-only")}>{item.label}</span>
                {index < step ? <span className="sr-only">, done</span> : null}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="mt-[1.6875rem] grid items-start gap-[1.3125rem] xl:grid-cols-[minmax(0,669fr)_minmax(0,385fr)]">
        <section aria-labelledby="step-title" className="min-w-0 rounded-lg border border-line bg-surface px-4 pb-[1.375rem] pt-[1.125rem] sm:px-[1.5625rem]">
          {step === 0 && <StudioStep {...fieldProps} zones={zones} origin={origin} fixed={mode.kind === "revise"} suggested={listedZone(form)} />}
          {step === 1 && <PlanStep {...fieldProps} locked={reader === "subscriber"} />}
          {step === 2 && <ArrangementStep {...fieldProps} payable={payable} subscriber={reader === "subscriber"} />}
          {step === 3 && <PaymentStep heading={heading} form={form} reader={reader} />}
          {step === REVIEW && <ReviewStep form={form} zones={zones} studioId={studioId} origin={origin} planPage={planPage} frontDesk={frontDesk} fixed={mode.kind !== "create"} reader={reader} clientFee={clientFee} go={go} heading={heading}
            reason={reason} setReason={(text) => { setReason(text); setReasonError(null); setDirty(true); }} reasonError={reasonError} />}
        </section>
        <OwnerPreview form={form} subscriber={reader === "subscriber"} />
      </div>

      {notice ? (
        <p role={notice.tone === "error" ? "alert" : "status"} className={cx("mt-5 rounded-md px-3 py-2 text-sm", notice.tone === "error" ? "bg-danger-surface text-danger-fg" : "bg-success-surface text-success-fg")}>{notice.text}</p>
      ) : null}

      <div className="mt-[1.875rem] flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t-2 border-line pt-5">
        <div className="flex gap-6">
          {step > first ? <button type="button" disabled={busy !== null} onClick={() => go(step - 1)} className={cx("inline-flex min-h-[44px] cursor-pointer items-center gap-3 rounded-sm text-[0.9375rem] font-bold hover:underline", FOCUS_RING)}><span aria-hidden="true">←</span>Back</button> : null}
          <button type="button" disabled={busy !== null} onClick={() => (dirty ? setLeaving(true) : leaveTo(home))} className={cx("inline-flex min-h-[44px] cursor-pointer items-center rounded-sm text-[0.9375rem] hover:underline", step > first ? "text-fg-muted" : "font-bold", FOCUS_RING)}>Cancel</button>
        </div>
        <div className="flex flex-wrap gap-3 max-sm:w-full max-sm:flex-col">
          {mode.kind === "create" ? <button type="button" aria-busy={busy === "draft"} disabled={busy !== null} onClick={saveDraft} className={light}>{busy === "draft" ? "Saving" : "Save draft"}</button> : null}
          {step < REVIEW ? <button type="button" disabled={busy !== null} onClick={() => go(step + 1)} className={dark}>Continue to {STEPS[step + 1]!.label.toLowerCase()}</button> : (
            <>
              {current ? null : <button type="button" aria-busy={busy === "quiet"} disabled={busy !== null} onClick={() => submit(false, false)} className={light}>{mode.kind === "revise" ? "Save without sending" : "Create without sending"}</button>}
              <button type="button" aria-busy={busy === "send"} disabled={busy !== null} onClick={() => (current ? offer() : submit(true, false))} className={dark}>{busy === "send" ? "One moment" : main}</button>
            </>
          )}
        </div>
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
        onConfirm={() => leaveTo(home)}
        onCancel={() => setLeaving(false)}
      />
    </>
  );
}
