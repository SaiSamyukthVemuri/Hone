import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import {
  PICKER_CONSENT_WORDING,
  type PickerActionState,
  type PickerCandidate,
  type pickerVisibility,
} from "@/lib/sms/sender-picker-copy";

// HON-93 (e): the picker's steps as plain components (no hooks), so each state's output is provable with react-dom/server. SenderPicker
// owns the state and the actions; these only render. Steps: choose -> confirm (with the owner's two consents) -> done / error.

const place = (c: PickerCandidate) => [c.locality, c.region].filter(Boolean).join(", ");

/** Choose: one radio per candidate. Nothing is bought from this list; choosing only moves to confirm. */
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

/** The owner's two consents, unticked and required. The server refuses without both (consent_required) and records the version. */
export function PickerConsentFields() {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">Before this number is set up</legend>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consentTestText" value="yes" required />
        <span>{PICKER_CONSENT_WORDING.testText}</span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consentClientsOptIn" value="yes" required />
        <span>{PICKER_CONSENT_WORDING.clientsOptIn}</span>
      </label>
    </fieldset>
  );
}

export function PickerTestDestination() {
  return (
    <FieldLabel label="Your mobile number, for one test text" required hint="Only you receive this text. It confirms the number works.">
      <input name="testDestination" type="tel" autoComplete="tel" required className={fieldControlClass()} />
    </FieldLabel>
  );
}

/** Confirm: the exact number, the consents, the owner's test number, then the one action that sets it up. */
export function PickerConfirm({
  candidate,
  country,
  areaCode,
  pending,
  onBack,
}: {
  candidate: PickerCandidate;
  country: string;
  areaCode: string | null;
  pending: boolean;
  onBack?: () => void;
}) {
  return (
    <div data-picker-step="confirm" className="flex flex-col gap-3">
      <input type="hidden" name="phoneNumber" value={candidate.phoneNumber} />
      <input type="hidden" name="country" value={country} />
      <input type="hidden" name="areaCode" value={areaCode ?? ""} />
      <p className="text-sm">
        Set up <strong>{candidate.formatted}</strong>
        {place(candidate) ? ` (${place(candidate)})` : ""} as this studio&apos;s sending number. Texts to clients start only once the
        carrier approves it.
      </p>
      <PickerConsentFields />
      <PickerTestDestination />
      <div className="flex flex-wrap gap-2">
        {onBack ? <Button onClick={onBack}>Choose another</Button> : null}
        <Button type="submit" variant="primary" pending={pending} busyLabel="Setting up…">
          Set up this number
        </Button>
      </div>
    </div>
  );
}

/** Done or error. A refusal is an alert; a success is a status. Nothing yet renders nothing. */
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
};

/** Shown instead of the picker when the studio has (or may have) its sender. No form: a studio has one sending number. */
export function PickerUnavailableNotice({ visibility }: { visibility: Exclude<ReturnType<typeof pickerVisibility>, "picker"> }) {
  const n = NOTICE[visibility];
  return (
    <p data-picker-step={n.step} className="rounded-lg border border-line p-5 text-sm">
      {n.text}
    </p>
  );
}
