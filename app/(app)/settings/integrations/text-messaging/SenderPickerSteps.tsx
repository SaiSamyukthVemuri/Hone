import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import {
  pickerConsentFor,
  type PickerActionState,
  type PickerCandidate,
  type pickerVisibility,
} from "@/lib/sms/sender-picker-copy";
import type { SenderPricing } from "@/lib/sms/sender-pricing";
import { isTollFreeNumber } from "@/lib/sms/sender-status";


const place = (c: PickerCandidate) => [c.locality, c.region].filter(Boolean).join(", ");

export function PickerCandidates({ candidates, chosen }: { candidates: PickerCandidate[]; chosen?: string | null }) {
  return (
    <fieldset data-picker-step="choose" className="flex flex-col gap-2">
      <legend className="text-sm font-medium">Choose one number</legend>
      {candidates.map((c, i) => (
        <label key={c.phoneNumber} className="flex items-center gap-2 text-sm">
          <input type="radio" name="phoneNumber" value={c.phoneNumber} required defaultChecked={chosen ? chosen === c.phoneNumber : i === 0} />
          {c.formatted}
          {place(c) ? ` (${place(c)})` : ""}
        </label>
      ))}
    </fieldset>
  );
}

export function PickerConsentFields({ tollFree = false }: { tollFree?: boolean }) {
  const { wording } = pickerConsentFor(tollFree);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">Before this number is set up</legend>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consentTestText" value="yes" required />
        <span>{wording.testText}</span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consentClientsOptIn" value="yes" required />
        <span>{wording.clientsOptIn}</span>
      </label>
    </fieldset>
  );
}

export function PickerIdentityFields({
  displayNamePrefill,
  helpContactPrefill,
}: {
  displayNamePrefill: string | null;
  helpContactPrefill: string | null;
}) {
  return (
    <fieldset className="flex flex-col gap-2" data-picker-identity>
      <legend className="text-sm font-medium">How your texts introduce your studio</legend>
      <FieldLabel label="Short name for texts" required hint="Up to 30 characters. Clients see it at the start of every text.">
        <input
          name="smsDisplayName"
          required
          maxLength={30}
          defaultValue={displayNamePrefill ?? undefined}
          className={fieldControlClass()}
        />
      </FieldLabel>
      <FieldLabel label="Support contact for texts" required hint="An email address or phone number. Anyone who texts HELP to your studio's number is shown it. Don't use a personal mobile number: it would be shown publicly.">
        <input name="helpContact" required defaultValue={helpContactPrefill ?? undefined} className={fieldControlClass()} />
      </FieldLabel>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirmIdentity" value="yes" required />
        <span>Use this name in my studio&apos;s texts, and show this support contact to anyone who texts HELP.</span>
      </label>
    </fieldset>
  );
}

export function PickerCosts({ pricing }: { pricing: SenderPricing }) {
  return (
    <div data-picker-costs className="flex flex-col gap-1 text-sm">
      <p className="font-medium">What this costs</p>
      <ul className="flex flex-col gap-1">
        {pricing.lines.map((l) => (
          <li key={l.item} data-cost-line>
            {l.item}: {l.amount}
          </li>
        ))}
      </ul>
      <p>{pricing.note}</p>
      {pricing.payer ? <p>Charged to: {pricing.payer}</p> : null}
      <p className="text-xs">Prices as of {pricing.asOf}.</p>
    </div>
  );
}

export function PickerSubmit({ pricing, pending, label, busyLabel }: { pricing: SenderPricing; pending: boolean; label: string; busyLabel: string }) {
  if (!pricing.payer) {
    return (
      <Button type="submit" variant="primary" disabled>
        Pricing not yet confirmed
      </Button>
    );
  }
  return (
    <Button type="submit" variant="primary" pending={pending} busyLabel={busyLabel}>
      {label}
    </Button>
  );
}

export function PickerTestDestination() {
  return (
    <FieldLabel label="Your mobile number, for one test text" required hint="Only you receive this text. It confirms the number works.">
      <input name="testDestination" type="tel" autoComplete="tel" required className={fieldControlClass()} />
    </FieldLabel>
  );
}

export function PickerConfirm({
  candidate,
  country,
  areaCode,
  pending,
  pricing,
  onBack,
  testNumber,
  identity,
}: {
  identity?: ReactNode;
  testNumber?: ReactNode;
  candidate: PickerCandidate;
  country: string;
  areaCode: string | null;
  pending: boolean;
  pricing: SenderPricing;
  onBack?: () => void;
}) {
  return (
    <div data-picker-step="confirm" className="flex flex-col gap-3">
      <input type="hidden" name="phoneNumber" value={candidate.phoneNumber} />
      <input type="hidden" name="country" value={country} />
      <input type="hidden" name="areaCode" value={areaCode ?? ""} />
      <p className="text-sm">
        Set up <strong>{candidate.formatted}</strong>
        {place(candidate) ? ` (${place(candidate)})` : ""} as this studio&apos;s sending number. Texts from this number start only once the
        carrier approves it.
      </p>
      <PickerCosts pricing={pricing} />
      {identity ?? null}
      <PickerConsentFields tollFree={isTollFreeNumber(candidate.phoneNumber)} />
      {isTollFreeNumber(candidate.phoneNumber) ? null : (testNumber ?? <PickerTestDestination />)}
      <div className="flex flex-wrap gap-2">
        {onBack ? <Button onClick={onBack}>Choose another</Button> : null}
        <PickerSubmit pricing={pricing} pending={pending} label="Set up this number" busyLabel="Setting up…" />
      </div>
    </div>
  );
}

export function PickerResult({ state }: { state: PickerActionState }) {
  if (!state.message) return null;
  return state.ok ? (
    <p role="status" data-picker-step="done" className="text-sm">
      {state.message}
    </p>
  ) : (
    <p role="alert" data-picker-step="error" className="text-sm">
      {state.message}
    </p>
  );
}

const NOTICE: Record<Exclude<ReturnType<typeof pickerVisibility>, "picker">, { step: string; text: string }> = {
  already_has_sender: {
    step: "already-has-sender",
    text: "This studio already has its one sending number. To change it, contact Hone support.",
  },
  in_progress: { step: "in-progress", text: "Number setup is in progress for this studio. Check back in a minute." },
  unavailable: { step: "unavailable", text: "The sending number's status could not be read, so setup is not offered right now. Reload to try again." },
  provisioning_off: { step: "provisioning-off", text: "Choosing a sending number of your own is not open yet. Your texts are not affected." },
};

export function PickerUnavailableNotice({ visibility }: { visibility: Exclude<ReturnType<typeof pickerVisibility>, "picker"> }) {
  const n = NOTICE[visibility];
  return (
    <p data-picker-step={n.step} className="rounded-lg border border-line p-5 text-sm">
      {n.text}
    </p>
  );
}
