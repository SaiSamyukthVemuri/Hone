import { Button } from "@/components/ui/button";
import {
  pickerConsentFor,
  TEXTING_INCLUDED_COPY,
  type PickerActionState,
  type PickerCandidate,
  type pickerVisibility,
} from "@/lib/sms/sender-picker-copy";
import { SetupCheckbox, type FieldProps } from "./SetupFormFields";

export const place = (c: PickerCandidate) => [c.locality, c.region].filter(Boolean).join(", ");

export function PickerCandidates({ candidates }: { candidates: PickerCandidate[] }) {
  return (
    <fieldset data-picker-step="choose" className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Choose the number your clients will see</legend>
      {candidates.map((c, i) => (
        <label
          key={c.phoneNumber}
          data-picker-candidate
          className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-2 rounded-md border border-line p-3 text-sm has-[:checked]:border-current has-[:checked]:font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring"
        >
          <input type="radio" name="phoneNumber" value={c.phoneNumber} required defaultChecked={i === 0} className="size-4 shrink-0" />
          <span className="tabular-nums">{c.formatted}</span>
          {place(c) ? ` (${place(c)})` : ""}
          <span className="ml-auto text-xs font-normal">Included in your plan</span>
        </label>
      ))}
    </fieldset>
  );
}

export function PickerConsentFields({ tollFree, errors, clear }: { tollFree: boolean } & FieldProps) {
  const { wording } = pickerConsentFor(tollFree);
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">Before this number is set up</legend>
      <SetupCheckbox name="consentTestText" error={errors.consentTestText} onChange={() => clear("consentTestText")}>{wording.testText}</SetupCheckbox>
      <SetupCheckbox name="consentClientsOptIn" error={errors.consentClientsOptIn} onChange={() => clear("consentClientsOptIn")}>{wording.clientsOptIn}</SetupCheckbox>
    </fieldset>
  );
}

export function PickerIncluded() {
  return (
    <p data-picker-included className="text-sm">
      {TEXTING_INCLUDED_COPY}
    </p>
  );
}

export function PickerSubmit({ pending, disabled = false, label, busyLabel }: { pending: boolean; disabled?: boolean; label: string; busyLabel: string }) {
  return (
    <Button type="submit" variant="primary" pending={pending} disabled={disabled} busyLabel={busyLabel}>
      {label}
    </Button>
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
