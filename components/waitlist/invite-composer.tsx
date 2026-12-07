"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { isConsultationService } from "@/lib/booking/consultation";
import { capacityLines } from "@/lib/waitlist/consultation-capacity";
import type { WindowCapacityResult } from "@/app/(app)/settings/waitlist/window-capacity-actions";
import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { SectionLabel } from "@/components/ui/section-label";
import {
} from "@/lib/waitlist/invitation-window";
import {
  ALLOWED_DAYS_PRESET_LABEL,
  BOOKING_WINDOW_PRESETS,
  WEEKDAYS_IN_DISPLAY_ORDER,
  activeAllowedDaysPreset,
  activeWindowPreset,
  scopeSummary,
  sendState,
  validateDraft,
  type AllowedDaysPreset,
  type DraftFieldId,
  type InviteDraft,
  waitlistDomId,
  COMPOSER_FIELD_NAMES,
  CUSTOM_PRESET_VALUE,
  composerIdentity,
  composerReducer,
  initialComposerState,
  type ComposerEvent,
  type ComposerState,
  type InviteComposerAction,
} from "@/lib/waitlist/b4-invitation-draft";
import {
  adapterMissingReason,
  BEYOND_ESTIMATE_CONFIRM_TEXT,
  type AdapterCapabilities,
} from "@/lib/waitlist/invite-to-book-contract";
import {
  useInviteOutcomeAction,
  useInviteOutcomeFor,
  useInviteOutcomePending,
} from "@/components/waitlist/invite-outcome-boundary";

// ===========================================================================
// WAIT-03 B4 — the invitation composer
// ===========================================================================
//
// ONE SCREEN, THREE QUESTIONS, ONE SEND. Not a wizard.
//
// IT WAS FOUR QUESTIONS UNTIL THE WINDOW BECAME FIXED. The fourth was
// "Invitation expires" — presets 24/48/72/168 plus a custom 1..168 field — and
// it is gone, not defaulted. Level 3 is a FIXED 48-hour opportunity, so there
// is no expiry question to answer, no control to leave at a default, and no
// form field a submission could carry one in. The window is supplied by the
// server from `WAIT_INVITATION_TTL_HOURS`.
//
// The earlier revision was a six-step rail — who, service, horizon, days,
// expiry, review — with a numbered progress strip across the top. Every step
// but one held a single control, so the rail was five screens of navigation
// wrapped around four decisions, and the practitioner could not see what they
// had chosen without walking back through it. Inviting one person to book is
// not a workflow; it is a short form with sensible defaults, and every field
// below already has one.
//
// WHO is not a step here either. The composer opens FROM a row, so the person
// is already chosen and is named in the heading. Choosing people inside the
// composer is what made "invite these five" and "invite the next five" look
// like one control, when they are two different commands against two different
// server contracts — and only one of them accepts a list of people at all.
//
// STATE IS A PROP. `draft` and `serviceName` are supplied by the caller, so
// this component holds none and needs no client boundary — the same rule the
// Button primitive follows with `pending`. WHICH PRESET READS AS PRESSED IS
// DERIVED from the draft's value rather than passed alongside it; see the note
// on `activeWindowPreset`.
//
// EVERY FIELD IS A REQUIREMENT ON B2, NOT A NOTE TO SELF. The earlier revision
// badged service, window and days "Not enforced yet" and let the send proceed
// anyway, which is a form that asks a question it intends to discard. The
// ruling is now the other way round: the scope is part of the invitation, the
// adapter contract demands it, and an adapter that cannot carry it refuses the
// send instead of quietly widening it.

/** The id an error message carries, and the id a control points at. ONE
 *  function, so a control can never reference an id the message does not use —
 *  a dangling `aria-describedby` announces that an explanation exists and then
 *  has none to give, which is worse than no association at all.
 *
 *  NAMESPACED PER ENTRY, through the same factory the row uses. These were
 *  global constants — `composer-error-service`, `composer-label-days`,
 *  `composer-send-reason` — so two mounted composers emitted identical ids and
 *  the second one's `aria-labelledby`/`aria-describedby` resolved to the FIRST
 *  one's content: a screen reader announcing another person's validation error.
 *  That is the row's own id-collision defect, repeated one component over in
 *  the same change, which is why the factory now lives in one place. */
export function composerErrorId(entryId: string, field: DraftFieldId): string {
  return waitlistDomId(entryId, `composer-error-${field}`);
}

function composerLabelId(entryId: string, field: DraftFieldId): string {
  return waitlistDomId(entryId, `composer-label-${field}`);
}

function FieldSection({
  entryId,
  id,
  title,
  error,
  children,
}: {
  entryId: string;
  id: DraftFieldId;
  title: string;
  error?: string;
  children: React.ReactNode;
}) {
  const errorId = error ? composerErrorId(entryId, id) : undefined;
  return (
    <section
      data-testid={`composer-field-${id}`}
      className="flex flex-col gap-2 border-b border-line px-4 py-4 last:border-b-0"
    >
      <span id={composerLabelId(entryId, id)}>
        <SectionLabel size="caption">{title}</SectionLabel>
      </span>
      {children}
      {error && (
        <span
          id={errorId}
          data-testid={`composer-error-${id}`}
          className="text-xs leading-snug text-danger"
        >
          {error}
        </span>
      )}
    </section>
  );
}

function PresetRadio({
  name,
  value,
  testId,
  checked,
  onSelect,
  children,
}: {
  name: string;
  value: string | number;
  testId: string;
  checked: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className="block w-full sm:w-auto">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onSelect}
        data-testid={testId}
        className="peer sr-only"
      />
      <span
        className={cx(
          buttonClasses({ variant: "secondary", size: "sm", fullWidth: true }),
          "sm:w-auto",
          "peer-checked:border-accent peer-checked:text-accent",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent",
        )}
      >
        {children}
      </span>
    </label>
  );
}

function WeekdayCheckbox({
  value,
  testId,
  checked,
  onToggle,
  children,
}: {
  value: number;
  testId: string;
  checked: boolean;
  onToggle: (checked: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <input
        type="checkbox"
        name={COMPOSER_FIELD_NAMES.allowedWeekdays}
        value={value}
        checked={checked}
        onChange={(event) => onToggle(event.currentTarget.checked)}
        data-testid={testId}
        className="peer sr-only"
      />
      <span
        className={cx(
          buttonClasses({ variant: "secondary", size: "sm" }),
          "min-w-[3.25rem]",
          "peer-checked:border-accent peer-checked:text-accent",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent",
        )}
      >
        {children}
      </span>
    </label>
  );
}

/**
 * The composer, holding the practitioner's live answers.
 *
 * A CLIENT COMPONENT, AND ONLY THIS ONE. It was server-rendered from a frozen
 * `draft` prop while the browser's own controls moved independently, so the
 * summary, the validation and the Send state all described a draft the
 * practitioner had already changed. Interaction state is the smallest thing
 * that fixes that, and it is all this boundary buys: no data fetching, no
 * authority, no mutation. The form's action still comes from outside.
 */
export function InviteComposer(props: InviteComposerProps) {
  return (
    <StatefulInviteComposer
      key={composerIdentity(props.entryId, props.draft)}
      {...props}
    />
  );
}

function StatefulInviteComposer(props: InviteComposerProps) {
  const [state, dispatch] = useReducer(composerReducer, props.draft, initialComposerState);
  const [capacity, setCapacity] = useState<CapacityView>({ status: "idle" });
  const [recheck, setRecheck] = useState(0);
  const onRecheck = useCallback(() => setRecheck((n) => n + 1), []);
  const { estimateCapacity } = props;
  const { serviceId, windowDays, allowedWeekdays } = state.draft;
  const weekdaysKey = allowedWeekdays === null ? "any" : [...allowedWeekdays].sort().join(",");

  useEffect(() => {
    if (!estimateCapacity || serviceId === null || !Number.isInteger(windowDays)) {
      setCapacity({ status: "idle" });
      return;
    }
    let cancelled = false;
    setCapacity({ status: "loading" });
    const timer = setTimeout(() => {
      estimateCapacity({
        serviceId,
        windowDays,
        allowedWeekdays: allowedWeekdays === null ? null : [...allowedWeekdays],
      })
        .then((r) => {
          if (cancelled) return;
          setCapacity(
            r.ok
              ? { status: "ok", lines: capacityLines({ fit: r.fit, outstanding: r.outstanding, open: r.open }, r.outstandingScope), open: r.open }
              : { status: "unavailable" },
          );
        })
        .catch(() => {
          if (!cancelled) setCapacity({ status: "unavailable" });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estimateCapacity, serviceId, windowDays, weekdaysKey, recheck]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setRecheck((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  return (
    <InviteComposerView
      {...props}
      state={state}
      dispatch={dispatch}
      capacity={capacity}
      onRecheck={estimateCapacity ? onRecheck : undefined}
    />
  );
}

/**
 * Send, with duplicate-submission protection scoped to ITS OWN form.
 *
 * `useFormStatus` reads the enclosing form, so inviting Sarah does not freeze
 * Amara's row — which a boundary-wide pending flag would have done. The guard
 * matters because a second press while a send is in flight can commit a second
 * admission: the first may already hold the round's allowance while its answer
 * is still on the wire.
 */
/**
 * What a form submission does when the estimate may be zero. At zero, only the explicit "Invite anyway" (and the composer's own Cancel) go through;
 * Send, or an Enter key that submits through it, asks first. Above zero, or with no estimate, every submission goes through as it always did.
 */
export function beyondEstimateSubmitStep(input: { atZero: boolean; via: string | null | undefined }): "ask" | "send" {
  if (!input.atZero) return "send";
  return input.via === "composer-invite-anyway" || input.via === "composer-cancel" ? "send" : "ask";
}

/**
 * Is the confirmation showing? Two things open it: the page's own estimate reads zero and the owner pressed Send for this scope, or the SERVER found
 * the estimate at zero and answered "needs confirmation" to a press for this scope. Cancel dismisses that particular answer; a new press makes a new
 * answer, so it asks again.
 */
export function beyondEstimateConfirmOpen(input: {
  atZero: boolean;
  confirmFor: string | null;
  scope: string;
  answer: { notice: { needsConfirmation?: boolean } } | null;
  dismissed: object | null;
}): boolean {
  if (input.atZero && input.confirmFor === input.scope) return true;
  return input.answer !== null && input.answer.notice.needsConfirmation === true && input.answer !== input.dismissed;
}

export function BeyondEstimateConfirm({ disabled, onCancel }: { disabled: boolean; onCancel: () => void }) {
  const { pending } = useFormStatus();
  return (
    <div data-testid="composer-beyond-confirm" role="alert" className="flex flex-col gap-3">
      <p className="text-sm leading-snug">{BEYOND_ESTIMATE_CONFIRM_TEXT}</p>
      <div className="flex flex-col gap-2 min-[480px]:flex-row">
        <button
          type="submit"
          name={COMPOSER_FIELD_NAMES.allowBeyondEstimate}
          value="true"
          disabled={disabled || pending}
          data-testid="composer-invite-anyway"
          className={buttonClasses({ variant: "primary", size: "md", fullWidth: true })}
        >
          {pending ? "Sending\u2026" : "Invite anyway"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={pending}
          data-testid="composer-beyond-cancel"
          className={buttonClasses({ variant: "quiet", size: "md", fullWidth: true })}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function SendInvitationButton({
  disabled,
  describedBy,
}: {
  disabled: boolean;
  describedBy?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      data-testid="composer-send"
      aria-describedby={describedBy}
      className={buttonClasses({ variant: "primary", size: "md", fullWidth: true })}
    >
      {pending ? "Sending…" : "Send invitation"}
    </button>
  );
}

export type InviteComposerProps = {
  entryId: string;
  entryName: string;
  draft: InviteDraft;
  /**
   * Every service the studio offers — UNFILTERED. The composer applies
   * `isConsultationService` itself rather than trusting a caller to have done
   * it, which is why `modality` is required here: the predicate reads it, and a
   * `{ id, name }` shape could not express the question at all.
   *
   * THE SAME PREDICATE THE BOOKING SURFACE USES. `lib/booking/consultation.ts`
   * exists so the visible service filter and the server-side guard cannot drift
   * apart — its own header says so — and an invitation is an offer to book
   * exactly through that surface. A separate rule here would let a
   * practitioner scope an invitation to a service the invitee's own booking
   * page will not show them.
   */
  services: ReadonlyArray<{ id: string; name: string; modality: string | null }>;
  /** `null` until an adapter satisfying `WaitlistInvitationAdapter` is bound. */
  capabilities?: AdapterCapabilities | null;
  action?: InviteComposerAction | null;
  cancelAction?: InviteComposerAction | null;
  /**
   * Why the surface is withholding the send, in the practitioner's words.
   *
   * The composer knows about drafts and adapters; it does not know about
   * invitation capacity, and should not. When the page withholds the send for a
   * reason of its own, it supplies that reason here rather than leaving the
   * generic "not connected yet" copy to explain a situation it does not
   * describe.
   */
  unavailableReason?: string | null;
  estimateCapacity?: (input: {
    serviceId: string;
    windowDays: number;
    allowedWeekdays: number[] | null;
  }) => Promise<WindowCapacityResult>;
};

export type CapacityView =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; lines: string[]; open?: number }
  | { status: "unavailable" };

export { BEYOND_ESTIMATE_CONFIRM_TEXT };

function scopeKey(draft: InviteDraft): string {
  return JSON.stringify([draft.serviceId, draft.windowDays, draft.allowedWeekdays === null ? null : [...draft.allowedWeekdays].sort((x, y) => x - y)]);
}

export function InviteComposerView({
  entryId,
  entryName,
  services,
  capabilities = null,
  action = null,
  cancelAction = null,
  unavailableReason = null,
  state,
  dispatch,
  capacity = { status: "idle" },
  onRecheck,
}: InviteComposerProps & {
  state: ComposerState;
  dispatch: (event: ComposerEvent) => void;
  capacity?: CapacityView;
  onRecheck?: () => void;
}) {
  const draft = state.draft;
  // FILTERED ONCE, then used for everything. Rendering and validation read the
  // same list, so a service the practitioner cannot see is also one the draft
  // cannot be valid for — the two could otherwise disagree, and the payload
  // would carry an id the select never offered.
  const bookableServices = services.filter((s) => isConsultationService(s));
  const draftContext = { serviceIds: bookableServices.map((s) => s.id) };
  const validation = validateDraft(draft, draftContext);
  const errors = validation.ok ? {} : validation.errors;
  const send = sendState(draft, capabilities, draftContext);
  const windowPreset = state.windowMode;
  const daysPreset = state.daysMode;
  const selectedService =
    bookableServices.find((s) => s.id === draft.serviceId) ?? null;
  const serviceName = selectedService?.name ?? null;
  const serviceMissing = draft.serviceId !== null && selectedService === null;

  const outcomeAction = useInviteOutcomeAction();

  const answered = useInviteOutcomeFor(entryId);
  const sending = useInviteOutcomePending();
  const [sentKey, setSentKey] = useState<string | null>(null);
  const atZero = capacity.status === "ok" && capacity.open === 0;
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  // THE SERVER MAY ASK TOO. If the page thought there was room but the server's own estimate is zero, it sends nothing and answers "needs
  // confirmation"; the same confirmation then opens here (until the owner cancels it), so nothing is ever sent silently.
  const [dismissed, setDismissed] = useState<object | null>(null);
  const answerForScope = answered !== null && sentKey !== null && sentKey === scopeKey(draft) && !sending ? answered : null;
  const confirming = beyondEstimateConfirmOpen({ atZero, confirmFor, scope: scopeKey(draft), answer: answerForScope, dismissed });
  const inlineAnswer = answerForScope !== null && answerForScope.notice.needsConfirmation !== true ? answerForScope : null;
  const answerPairRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inlineAnswer === null) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    answerPairRef.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [inlineAnswer]);

  const unbound = action === null && outcomeAction === null;
  const sendDisabled = send.disabled || unbound;
  const sendReason =
    unavailableReason ?? send.reason ?? (unbound ? adapterMissingReason("Send invitation") : undefined);

  return (
    <form
      action={outcomeAction ?? action ?? undefined}
      onSubmit={(e) => {
        const by = (e.nativeEvent as SubmitEvent).submitter;
        const via = by?.getAttribute("data-testid");
        // At zero, only the explicit "Invite anyway" may send. Send itself, and an Enter key that submits through it, opens the confirmation instead.
        if (beyondEstimateSubmitStep({ atZero, via }) === "ask") {
          e.preventDefault();
          setConfirmFor(scopeKey(draft));
          return;
        }
        if (via !== "composer-cancel") setSentKey(scopeKey(draft));
      }}
      className="flex flex-col"
      data-testid="invite-composer"
    >
      <input type="hidden" name={COMPOSER_FIELD_NAMES.entryId} value={entryId} />

      <header className="px-4 py-4">
        <h2 className="text-base font-medium text-fg">
          Invite {entryName} to book
        </h2>
      </header>

      <FieldSection entryId={entryId} id="service" title="Service" error={errors.service}>
        <select
          name={COMPOSER_FIELD_NAMES.serviceId}
          required
          data-testid="composer-service"
          aria-labelledby={composerLabelId(entryId, "service")}
          aria-invalid={errors.service ? true : undefined}
          aria-describedby={errors.service ? composerErrorId(entryId, "service") : undefined}
          value={draft.serviceId ?? ""}
          onChange={(event) =>
            dispatch({
              type: "service",
              serviceId: event.currentTarget.value === "" ? null : event.currentTarget.value,
            })
          }
          className={fieldControlClass()}
        >
          {/* THE VANISHED CHOICE KEEPS ITS PLACE, AND ITS OWN WORDS.
              A controlled select whose value matches no option falls back to
              displaying the FIRST one — the prompt. The field would then look
              merely unanswered while the state still held a dead id, and
              selecting the option that already appears selected fires no change
              event, so the practitioner could not even clear it. Rendering the stale value as its own disabled option
              keeps it visibly wrong and leaves the prompt a different,
              choosable state. */}
          {serviceMissing && draft.serviceId !== null && (
            <option value={draft.serviceId} disabled>
              Previously selected service is unavailable
            </option>
          )}
          {/* A PROMPT, NOT A SCOPE. This used to read "Any service" and count as
              a real answer; the admission authority mints a service-scoped
              invitation, so there is no unscoped send to offer. It stays
              selectable — the practitioner may return to "not chosen" — but the
              draft is invalid while it is selected, and Send is shut. */}
          <option value="">Choose a service</option>
          {bookableServices.map((service) => (
            <option key={service.id} value={service.id}>
              {service.name}
            </option>
          ))}
        </select>
        {/* A SELECTED DISABLED OPTION IS NOT A SUCCESSFUL CONTROL. The browser
            omits `service_id` entirely for it, and an absent service reads as
            "any service" — so the screen would say the choice is unavailable
            while the submission quietly said the widest thing possible. This
            hidden field carries the stale id through serialization so the
            payload keeps saying what the practitioner is looking at.

            IT EXISTS ONLY WHILE THE CHOICE IS STALE. Returning to the prompt or
            picking a real service makes `serviceMissing` false, the field is
            gone in that same render, and the select serializes normally — so
            there is never a moment with two `service_id` values. */}
        {serviceMissing && draft.serviceId !== null && (
          <input
            type="hidden"
            name={COMPOSER_FIELD_NAMES.serviceId}
            value={draft.serviceId}
            data-testid="composer-service-stale"
          />
        )}
      </FieldSection>

      <FieldSection entryId={entryId} id="window" title="Booking window" error={errors.window}>
        <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {BOOKING_WINDOW_PRESETS.map((preset) => (
            <li key={preset.days} className="w-full sm:w-auto">
              <PresetRadio
                name={COMPOSER_FIELD_NAMES.windowDays}
                value={preset.days}
                testId={`composer-window-${preset.days}`}
                checked={windowPreset === preset.days}
                onSelect={() => dispatch({ type: "windowPreset", preset: preset.days })}
              >
                {preset.label}
              </PresetRadio>
            </li>
          ))}
          <li className="w-full sm:w-auto">
            <PresetRadio
              name={COMPOSER_FIELD_NAMES.windowDays}
              value={CUSTOM_PRESET_VALUE}
              testId="composer-window-custom"
              checked={windowPreset === "custom"}
              onSelect={() => dispatch({ type: "windowPreset", preset: CUSTOM_PRESET_VALUE })}
            >
              Custom
            </PresetRadio>
          </li>
        </ul>
        {/* RENDERED ONLY WHILE CUSTOM IS SELECTED. An inactive number field left
            in the form is not merely clutter: `min`/`max` on it take part in the
            browser's own constraint validation, so an out-of-range leftover
            would block a submit the practitioner has since made valid — and
            block Cancel with it. Leaving Custom removes it from the form. */}
        {windowPreset === CUSTOM_PRESET_VALUE && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-fg-muted">Days from today</span>
            <input
              type="number"
              name={COMPOSER_FIELD_NAMES.windowDaysCustom}
              inputMode="numeric"
              min={1}
              max={365}
              data-testid="composer-window-days"
              value={Number.isFinite(draft.windowDays) ? draft.windowDays : ""}
              onChange={(event) =>
                dispatch({
                  type: "windowCustom",
                  days: event.currentTarget.value === "" ? Number.NaN : Number(event.currentTarget.value),
                })
              }
              aria-invalid={errors.window ? true : undefined}
              aria-describedby={errors.window ? composerErrorId(entryId, "window") : undefined}
              className={fieldControlClass()}
            />
        </label>
        )}
      </FieldSection>

      <FieldSection entryId={entryId} id="days" title="Allowed days" error={errors.days}>
        <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {(
            ["every", "weekdays", "weekends", "custom"] as ReadonlyArray<AllowedDaysPreset>
          ).map((preset) => (
            <li key={preset} className="w-full sm:w-auto">
              <PresetRadio
                name={COMPOSER_FIELD_NAMES.allowedDaysPreset}
                value={preset}
                testId={`composer-days-${preset}`}
                checked={daysPreset === preset}
                onSelect={() => dispatch({ type: "daysPreset", preset })}
              >
                {ALLOWED_DAYS_PRESET_LABEL[preset]}
              </PresetRadio>
            </li>
          ))}
        </ul>
        {daysPreset === "custom" && (
          // MONDAY FIRST, WHICH IS NOT INDEX ORDER. The value is 0=Sunday, the
          // week a studio reads starts on Monday, and the display order travels
          // with the index precisely so selecting "Mon–Fri" by position cannot
          // quietly select Sunday–Thursday.
          // THE GROUP CARRIES IT, NOT EACH TOGGLE. "Choose at least one day" is
          // a fact about the SET, not about Monday; repeating it on all seven
          // buttons would announce the same error seven times and still not say
          // which control fixes it.
          // NO `aria-invalid` HERE, AND THAT IS CORRECT. ARIA supports it on
          // widget roles, not on `group` — assistive tech ignores it and the
          // repo's own a11y lint rejects it. The invalid state reaches the user
          // through the description instead, which is the part they actually
          // hear on entering the group. Marking the seven toggles individually
          // would be the alternative, and it would be wrong twice over: no
          // single day is invalid, and it would announce one error seven times.
          <div
            role="group"
            data-testid="composer-weekday-group"
            aria-labelledby={composerLabelId(entryId, "days")}
            aria-describedby={errors.days ? composerErrorId(entryId, "days") : undefined}
          >
          <ul className="flex flex-wrap gap-2" data-testid="composer-weekdays">
            {WEEKDAYS_IN_DISPLAY_ORDER.map((day) => (
              <li key={day.index}>
                <WeekdayCheckbox
                  value={day.index}
                  testId={`composer-weekday-${day.index}`}
                  checked={draft.allowedWeekdays?.includes(day.index) ?? false}
                  onToggle={(checked) => dispatch({ type: "weekday", index: day.index, checked })}
                >
                  {day.label}
                </WeekdayCheckbox>
              </li>
            ))}
          </ul>
          </div>
        )}
      </FieldSection>

      <div className="flex flex-col gap-3 border-t border-line px-4 py-4">
        {capacity.status !== "idle" && (
          <div
            data-testid="composer-capacity"
            role="status"
            aria-live="polite"
            className="flex flex-col gap-1 text-sm leading-snug text-fg-muted"
          >
            {capacity.status === "loading" && <p>Checking availability&hellip;</p>}
            {capacity.status === "unavailable" && (
              <p>We couldn&rsquo;t check availability just now. Nothing is reserved.</p>
            )}
            {capacity.status === "ok" && capacity.lines.map((line) => <p key={line}>{line}</p>)}
            {validation.ok && capacity.status === "ok" && capacity.open !== undefined && capacity.open > 0 && (
              <p className="font-medium text-fg">
                After inviting {entryName}, you could invite {capacity.open - 1} more {capacity.open === 2 ? "person" : "people"} at this estimate.
              </p>
            )}
            {onRecheck && capacity.status !== "loading" && (
              <button
                type="button"
                onClick={onRecheck}
                data-testid="composer-capacity-recheck"
                className="self-start underline"
              >
                Check again
              </button>
            )}
          </div>
        )}
        {validation.ok && (
          <p data-testid="composer-summary" className="text-sm leading-snug text-fg-muted">
            They will be able to book {scopeSummary(draft, serviceName)}.
          </p>
        )}
        {sendReason && (
          <span
            id={waitlistDomId(entryId, "composer-send-reason")}
            data-testid="composer-send-reason"
            className="text-xs leading-snug text-fg-muted"
          >
            {sendReason}
          </span>
        )}
        <div
          ref={answerPairRef}
          data-testid="composer-answer-pair"
          className="flex scroll-mb-4 scroll-mt-[calc(var(--settings-top,4.5rem)+4rem)] flex-col gap-3 min-[700px]:scroll-mt-[calc(var(--settings-top,4.5rem)+1rem)]"
        >
        {inlineAnswer && (
          <p
            role={inlineAnswer.notice.tone === "error" ? "alert" : "status"}
            data-testid="composer-outcome"
            data-tone={inlineAnswer.notice.tone}
            className={
              inlineAnswer.notice.tone === "error"
                ? "text-sm leading-snug text-danger"
                : "text-sm leading-snug text-fg"
            }
          >
            {inlineAnswer.notice.message}
          </p>
        )}
        {confirming ? (
          <BeyondEstimateConfirm
            disabled={sendDisabled}
            onCancel={() => {
              setConfirmFor(null);
              setDismissed(answerForScope);
            }}
          />
        ) : (
          <SendInvitationButton
            disabled={sendDisabled}
            describedBy={sendReason ? waitlistDomId(entryId, "composer-send-reason") : undefined}
          />
        )}
        </div>
        <button
          type="submit"
          // LEAVING MUST NEVER BE BLOCKED BY A FIELD YOU ARE LEAVING BEHIND.
          // Without this, a half-typed custom number makes the browser refuse
          // to run Cancel and points at the very control the practitioner is
          // trying to abandon.
          formNoValidate
          formAction={cancelAction ?? undefined}
          disabled={cancelAction === null}
          data-testid="composer-cancel"
          className={buttonClasses({ variant: "quiet", size: "md", fullWidth: true })}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
