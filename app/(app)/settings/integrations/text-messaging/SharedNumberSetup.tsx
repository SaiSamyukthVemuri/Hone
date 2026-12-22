"use client";

import { useActionState, useEffect, useId } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { SHARED_NUMBER_CONSENT_WORDING, type SharedNumberState } from "@/lib/sms/shared-number-setup";
import { requestSharedNumberAction, type SharedNumberActionState } from "./shared-number-actions";
import { FieldError, SetupCheckbox, StudioDetailsFields, type StudioDetailsPrefill } from "./SetupFormFields";
import { sharedNumberErrors } from "./setup-fields";
import { useSetupForm } from "./use-setup-form";

const IDLE: SharedNumberActionState = { ok: false, message: null };

type SetupProps = { state: SharedNumberState; prefill: StudioDetailsPrefill; timezone: string };

// Constraint: an answer belongs to one request, so each new server state starts a fresh form.
export function SharedNumberSetup(props: SetupProps) {
  return <SharedNumberPanel key={props.state.kind} {...props} />;
}

function SharedNumberPanel({ state, prefill, timezone }: SetupProps) {
  const router = useRouter();
  const [answer, request, pending] = useActionState(requestSharedNumberAction, IDLE);
  const accepted = answer.ok;
  useEffect(() => {
    if (accepted) router.refresh();
  }, [accepted, router]);

  return (
    <section data-testid="shared-number-setup" data-shared-state={state.kind} aria-labelledby="shared-number-heading" className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <h3 id="shared-number-heading" className="text-sm font-semibold">Hone&apos;s shared number</h3>
      {state.kind === "unreadable" ? (
        <p role="alert" className="text-sm">The shared number is temporarily unavailable. Nothing was changed. Reload to try again.</p>
      ) : state.kind === "approved" ? (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">Approved</p>
          <p>Your studio can text clients from Hone&apos;s shared number. Choose which texts go out in your text-message preferences.</p>
        </div>
      ) : state.kind === "awaiting_approval" || accepted ? (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">Waiting for Hone&apos;s approval</p>
          <p>
            {state.kind === "awaiting_approval" ? `You sent your request on ${requestedOn(state.requestedAt, timezone)}. ` : "Your request was sent. "}
            There is nothing to do for now. This page shows Hone&apos;s answer, and email reminders still go out as usual.
          </p>
        </div>
      ) : (
        <>
          {state.kind === "declined" ? (
            <div role="status" className="flex flex-col gap-1 text-sm">
              <p className="font-medium">Not approved</p>
              <p>{state.reason ?? "Hone did not record a reason. Contact Hone support to ask."}</p>
              <p>You can correct the details below and ask again, or choose your own number.</p>
            </div>
          ) : (
            <p className="text-sm">Clients see Hone&apos;s number on these texts. Your studio&apos;s name in each text tells them who it is from.</p>
          )}
          <RequestForm answer={answer} request={request} pending={pending} prefill={prefill} again={state.kind === "declined"} />
        </>
      )}
    </section>
  );
}

function requestedOn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone }).format(new Date(iso));
}

function RequestForm({ answer, request, pending, prefill, again }: {
  answer: SharedNumberActionState;
  request: (form: FormData) => void;
  pending: boolean;
  prefill: StudioDetailsPrefill;
  again: boolean;
}) {
  const consentErrorId = useId();
  const { ref, errors, onSubmit, clear } = useSetupForm({ answer, pending, validate: sharedNumberErrors, submit: request });
  const consent = { invalid: Boolean(errors.consent), describedBy: errors.consent ? consentErrorId : undefined, onChange: () => clear("consent") };
  return (
    <form ref={ref} action={request} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <StudioDetailsFields sending="shared" prefill={prefill} errors={errors} clear={clear} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Before you ask</legend>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>Other studios text from this number too. When a client replies STOP, texts from every studio on it stop for that phone.</li>
          <li>Clients cannot reply to your studio on this number. A HELP reply is answered with Hone&apos;s support address.</li>
          <li>Texts go to Canadian phone numbers only.</li>
          <li>Hone approves each studio before its first text.</li>
        </ul>
        <SetupCheckbox name="consentClientsOptIn" {...consent}>{SHARED_NUMBER_CONSENT_WORDING.clientsOptIn}</SetupCheckbox>
        <SetupCheckbox name="consentSharedNumber" {...consent}>{SHARED_NUMBER_CONSENT_WORDING.sharedNumber}</SetupCheckbox>
        {errors.consent ? <FieldError id={consentErrorId}>{errors.consent}</FieldError> : null}
      </fieldset>
      <div>
        <Button type="submit" variant="primary" pending={pending} busyLabel="Sending request…">
          {again ? "Ask Hone again" : "Ask Hone to approve"}
        </Button>
      </div>
      {!answer.ok && answer.message ? <p role="alert" className="text-sm">{answer.message}</p> : null}
    </form>
  );
}
