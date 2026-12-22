"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { PICKER_IDLE, type PickerActionState, type PickerCandidate, type PickerResume } from "@/lib/sms/sender-picker-copy";
import { isTollFreeNumber } from "@/lib/sms/sender-status";
import { retrySavedSenderNumberAction, searchSenderNumbersAction, selectSenderNumberAction } from "./actions";
import { PickerCandidates, PickerConsentFields, PickerIncluded, PickerResult, PickerSubmit, place } from "./SenderPickerSteps";
import { SetupTextField, StudioDetailsFields, type StudioDetailsPrefill } from "./SetupFormFields";
import { useNoteProgress } from "./SetupSteps";
import { areaCodeErrors, ownNumberErrors, studioDetailsErrors } from "./setup-fields";
import { TestNumberVerification } from "./TestNumberVerification";
import { useSetupForm } from "./use-setup-form";

const COUNTRY_NAME: Record<"US" | "CA", string> = { US: "United States", CA: "Canada" };

function CountryNotConfirmed() {
  return (
    <p data-picker-step="country-not-confirmed" className="text-sm">
      Your studio&apos;s country is not confirmed yet, so texting cannot be set up. Contact Hone support to confirm it; the
      number follows that country.
    </p>
  );
}

export function SenderPicker({
  country,
  identityPrefill,
  detailsConfirmed = false,
  resume: resumeProp = null,
}: {
  country: "US" | "CA" | null;
  identityPrefill: StudioDetailsPrefill;
  detailsConfirmed?: boolean;
  resume?: PickerResume | null;
}) {
  const [selected, select, selecting] = useActionState(selectSenderNumberAction, PICKER_IDLE);
  const [retried, retry, retrying] = useActionState(retrySavedSenderNumberAction, PICKER_IDLE);
  const [found, search, searching] = useActionState(searchSenderNumbersAction, PICKER_IDLE);
  const [picked, setPicked] = useState<PickerCandidate | null>(null);
  const taken = selected.ok ? null : (selected.taken ?? null);
  const resume = resumeProp && resumeProp.phoneNumber !== taken ? resumeProp : null;
  const saved = resume?.method === "saved";
  const chosen: PickerCandidate | null = resume
    ? { phoneNumber: resume.phoneNumber, formatted: formatSmsSenderNumber(resume.phoneNumber) ?? resume.phoneNumber, locality: null, region: null }
    : picked && picked.phoneNumber !== taken ? picked : null;
  const areaCode = resume ? resume.areaCode : found.ok ? (found.areaCode ?? null) : null;

  return (
    <section data-testid="sender-picker" aria-labelledby="sender-picker-heading" className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <h3 id="sender-picker-heading" className="text-sm font-semibold">
        {resume ? `Finish setting up ${chosen?.formatted}` : chosen ? "Set up your number" : "Choose your number"}
      </h3>
      {country === null && !resume ? <CountryNotConfirmed /> : null}
      {chosen ? (
        <ReviewForm
          key={chosen.phoneNumber}
          chosen={chosen}
          country={resume?.country ?? country ?? ""}
          areaCode={areaCode}
          prefill={identityPrefill}
          startAtFinish={resume !== null && detailsConfirmed}
          answer={saved ? retried : selected}
          submit={saved ? retry : select}
          pending={saved ? retrying : selecting}
          onBack={resume ? undefined : () => setPicked(null)}
        />
      ) : country ? (
        <NumberSearch country={country} found={found} search={search} searching={searching} taken={taken} takenAnswer={selected} onPick={setPicked} />
      ) : null}
    </section>
  );
}

function NumberSearch({ country, found, search, searching, taken, takenAnswer, onPick }: {
  country: "US" | "CA";
  found: PickerActionState;
  search: (form: FormData) => void;
  searching: boolean;
  taken: string | null;
  takenAnswer: PickerActionState;
  onPick: (candidate: PickerCandidate | null) => void;
}) {
  const { ref, errors, onSubmit, clear } = useSetupForm({ answer: found, pending: searching, validate: areaCodeErrors, submit: search });
  const candidates = found.ok ? (found.candidates ?? []).filter((c) => c.phoneNumber !== taken) : [];
  const page = found.ok ? (found.page ?? 0) : 0;
  return (
    <>
      <p className="text-sm">
        This is the number your clients see on every text from your studio. Looking at numbers sets nothing up: you confirm your choice on the next step.
      </p>
      <form ref={ref} action={search} onSubmit={onSubmit} noValidate data-picker-step="search" className="flex flex-col gap-3">
        <p className="text-sm" data-picker-country={country}>
          <input type="hidden" name="country" value={country} />
          Country: <strong>{COUNTRY_NAME[country]}</strong>, your studio&apos;s confirmed country.
        </p>
        {country === "CA" ? (
          <SetupTextField
            label="Area code"
            hint="Optional. Clients often trust a local number. Leave it blank to see any available number."
            name="areaCode"
            inputMode="numeric"
            maxLength={3}
            error={errors.areaCode}
            onChange={() => clear("areaCode")}
          />
        ) : (
          <p className="text-sm">Hone offers toll-free numbers, which carriers approve for texting across the United States.</p>
        )}
        <div><Button type="submit" pending={searching} busyLabel="Searching…">Find numbers</Button></div>
        <PickerResult state={found} />
      </form>
      {taken ? <PickerResult state={takenAnswer} /> : null}
      {candidates.length > 0 ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("phoneNumber");
            onPick(candidates.find((c) => c.phoneNumber === value) ?? null);
          }}
        >
          <PickerCandidates candidates={candidates} />
          <div><Button type="submit" variant="primary">Review this number</Button></div>
        </form>
      ) : null}
      {found.ok && found.hasMore ? (
        <form action={search}>
          <input type="hidden" name="country" value={country} />
          <input type="hidden" name="page" value={page + 1} />
          <input type="hidden" name="areaCode" value={found.areaCode ?? ""} />
          <Button type="submit" variant="secondary" pending={searching} busyLabel="Loading…">Show more numbers</Button>
        </form>
      ) : null}
    </>
  );
}

function ReviewForm({ chosen, country, areaCode, prefill, startAtFinish, answer, submit, pending, onBack }: {
  chosen: PickerCandidate;
  country: string;
  areaCode: string | null;
  prefill: StudioDetailsPrefill;
  startAtFinish: boolean;
  answer: PickerActionState;
  submit: (form: FormData) => void;
  pending: boolean;
  onBack?: () => void;
}) {
  const tollFree = isTollFreeNumber(chosen.phoneNumber);
  const [stage, setStage] = useState<"details" | "finish">(startAtFinish ? "finish" : "details");
  const [mobileVerified, setMobileVerified] = useState(false);
  const note = useNoteProgress();
  const top = useRef<HTMLHeadingElement>(null);
  const next = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const finishing = stage === "finish";
  const { ref, errors, onSubmit, clear } = useSetupForm({
    answer,
    pending,
    validate: finishing ? ownNumberErrors : studioDetailsErrors,
    submit: finishing ? submit : () => setStage("finish"),
  });
  useEffect(() => {
    note({ openStep: !finishing ? "details" : tollFree ? null : "mobile" });
    if (!moved.current) {
      moved.current = true;
      if (onBack) top.current?.focus();
    } else {
      next.current?.focus();
    }
    return () => note({ openStep: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishing]);
  const mobileMissing = !tollFree && !mobileVerified;

  return (
    <form ref={ref} action={submit} onSubmit={onSubmit} noValidate data-picker-step="confirm" className="flex flex-col gap-5">
      <input type="hidden" name="phoneNumber" value={chosen.phoneNumber} />
      <input type="hidden" name="country" value={country} />
      <input type="hidden" name="areaCode" value={areaCode ?? ""} />
      <div className="flex flex-col gap-2">
        <h4 ref={top} tabIndex={-1} className="text-sm font-medium outline-hidden">The number your clients see</h4>
        <p className="text-sm">
          <strong className="tabular-nums">{chosen.formatted}</strong>
          {place(chosen) ? ` (${place(chosen)})` : ""}. Texts to clients start only once the carrier approves it.
        </p>
        <PickerIncluded />
        {onBack ? <div><Button onClick={onBack} disabled={pending}>Choose another number</Button></div> : null}
      </div>
      <StudioDetailsFields sending="own" prefill={prefill} errors={errors} clear={clear} />
      {finishing ? (
        <>
          {tollFree ? null : (
            <div className="flex flex-col gap-2">
              <h4 ref={next} tabIndex={-1} className="text-sm font-medium outline-hidden">Your own mobile, used only to check it is you</h4>
              <TestNumberVerification setupResult={answer} onVerified={setMobileVerified} />
            </div>
          )}
          {tollFree ? <h4 ref={next} tabIndex={-1} className="text-sm font-medium outline-hidden">Agree and turn on texting</h4> : null}
          <PickerConsentFields tollFree={tollFree} errors={errors} clear={clear} />
          <div className="flex flex-col gap-2">
            {mobileMissing ? <p className="text-sm text-fg-muted">Verify your own mobile above to continue.</p> : null}
            <div>
              <PickerSubmit
                pending={pending}
                disabled={mobileMissing}
                label={onBack ? "Enable texting" : "Retry this number"}
                busyLabel={onBack ? "Enabling texting…" : "Retrying…"}
              />
            </div>
          </div>
        </>
      ) : (
        <div><Button type="submit" variant="primary">Continue</Button></div>
      )}
      <PickerResult state={answer} />
    </form>
  );
}
