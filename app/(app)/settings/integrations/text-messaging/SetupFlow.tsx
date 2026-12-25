"use client";

import { startTransition, useActionState, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { PICKER_IDLE, type PickerCandidate, type PickerResume, type SetupFieldErrors } from "@/lib/sms/sender-picker-copy";
import { consentDisclosures, type SetupPath } from "@/lib/sms/setup-consent";
import { retrySavedSenderNumberAction, searchSenderNumbersAction, selectSenderNumberAction } from "./actions";
import { LearnMore } from "./LearnMore";
import { NumberChoice, NumberSearch, place } from "./NumberStep";
import { requestSharedNumberAction } from "./shared-number-actions";
import { ConsentFields, StudioDetailsFields, type ConsentTicks, type StudioDetails, type StudioDetailsPrefill } from "./SetupFormFields";
import { ChangesNeeded, RequestSubmitted } from "./SetupNotices";
import { SetupProgress, type SetupStep } from "./SetupProgress";
import { moveFocusToNextHeading, StepHeading } from "./StepHeading";
import { ownNumberErrors, sharedNumberErrors, verifiedMobileErrors } from "./setup-fields";
import type { TextChoice } from "@/lib/sms/text-kinds";
import { TextKindsFields } from "./TextKinds";
import { TestNumberVerification } from "./TestNumberVerification";
import { useSetupForm } from "./use-setup-form";

type Submission = { path: SetupPath; saved: boolean; form: FormData };
type Answer = { path: SetupPath | null; ok: boolean; message: string | null; fieldErrors?: SetupFieldErrors; taken?: string };
const IDLE: Answer = { path: null, ok: true, message: null };

async function submitSetup(_previous: Answer, { path, saved, form }: Submission): Promise<Answer> {
  if (path === "shared") {
    const { ok, message, fieldErrors } = await requestSharedNumberAction({ ok: false, message: null }, form);
    if (ok) moveFocusToNextHeading();
    return { path, ok, message, fieldErrors };
  }
  const out = await (saved ? retrySavedSenderNumberAction : selectSenderNumberAction)(PICKER_IDLE, form);
  if (out.ok) moveFocusToNextHeading();
  return out.ok ? { path, ok: true, message: null } : { path, ok: false, message: out.message, fieldErrors: out.fieldErrors, taken: out.taken };
}

const VALIDATE = { shared: sharedNumberErrors, dedicated: verifiedMobileErrors, toll_free: ownNumberErrors } as const;

export function SetupFlow({ options, step: openAt, country, prefill, texts = null, resume: resumeProp = null, changes }: {
  options: readonly [SetupPath, ...SetupPath[]];
  step: 1 | 2;
  country: "US" | "CA";
  prefill: StudioDetailsPrefill;
  texts?: TextChoice | null;
  resume?: PickerResume | null;
  changes?: { reason: string | null };
}) {
  const router = useRouter();
  const titleId = useId();
  const [answer, submit, submitting] = useActionState(submitSetup, IDLE);
  const [found, search, searching] = useActionState(searchSenderNumbersAction, PICKER_IDLE);
  const [seen, setSeen] = useState(answer);
  const [read, setRead] = useState<Answer | null>(null);
  const [mobileAnswer, setMobileAnswer] = useState(IDLE);
  const [path, setPath] = useState<SetupPath>(options[0]);
  const [step, setStep] = useState<SetupStep>(openAt);
  const [detailsOpened, setDetailsOpened] = useState(openAt === 2);
  const [areaCode, setAreaCode] = useState("");
  const [picked, setPicked] = useState<PickerCandidate | null>(null);
  const [details, setDetails] = useState<StudioDetails>({ name: prefill.displayName ?? "", contact: prefill.helpContact ?? "" });
  const [ticks, setTicks] = useState<Partial<Record<SetupPath, ConsentTicks>>>({});
  const [mobileVerified, setMobileVerified] = useState(false);
  if (seen !== answer) {
    setSeen(answer);
    if (answer.path === "dedicated") setMobileAnswer(answer);
    if (answer.fieldErrors) setStep(2);
  }

  const taken = answer.taken ?? null;
  const resume = resumeProp && resumeProp.phoneNumber !== taken ? resumeProp : null;
  const chosen: PickerCandidate | null = resume
    ? { phoneNumber: resume.phoneNumber, formatted: displayTextNumber(resume.phoneNumber), locality: null, region: null }
    : picked && picked.phoneNumber !== taken ? picked : null;
  // Constraint: a taken number or a lapsed mobile check takes the owner back to the step that can fix it.
  const shown: SetupStep = path === "dedicated" && !chosen ? 1 : step === 3 && path === "dedicated" && !mobileVerified ? 2 : step;
  if (shown !== step) setStep(shown);
  const accepted = answer.path !== null && answer.ok;

  const form = useSetupForm({
    answer,
    pending: submitting,
    validate: VALIDATE[path],
    submit: (data) => (path === "toll_free" ? submit({ path, saved: resume?.method === "saved", form: data }) : go(3)),
  });
  const { clear } = form;
  const onVerified = useCallback((verified: boolean) => {
    setMobileVerified(verified);
    if (verified) clear("testDestination");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const moved = useRef(false);
  useEffect(() => {
    moved.current = true;
  }, []);
  useEffect(() => {
    if (accepted) router.refresh();
  }, [accepted, router]);

  function go(next: SetupStep) {
    setRead(answer);
    setStep(next);
    if (next === 2) setDetailsOpened(true);
  }

  if (accepted) {
    return (
      <div className="flex flex-col gap-5">
        <SetupProgress step={3} />
        {path === "toll_free" ? <p role="status" className="text-sm">Number saved. Opening the last step…</p> : <RequestSubmitted path={path} />}
      </div>
    );
  }

  const refusal = !answer.ok && answer.message && answer.path === path && read !== answer ? <p role="alert" className="text-sm text-danger-fg">{answer.message}</p> : null;
  const back = (to: SetupStep) => <Button variant="quiet" disabled={submitting} onClick={() => go(to)}>Back</Button>;
  const title = shown === 3 ? "Request approval" : shown === 2 ? "Confirm your details" : path === "toll_free" ? "Your studio's texting number" : options.length === 1 && path === "shared" ? "Your number" : "Choose your number";

  return (
    <div className="flex flex-col gap-5">
      <SetupProgress step={shown} />
      <Card as="section" aria-labelledby={titleId} data-testid={path === "shared" ? "shared-number-setup" : "sender-picker"} data-setup-step={shown} className="flex flex-col gap-4">
        <StepHeading key={shown} id={titleId} moved={moved}>{title}</StepHeading>
        {changes && shown < 3 ? <ChangesNeeded reason={changes.reason} /> : null}

        {shown === 1 ? (
          <>
            <NumberChoice options={options} path={path} onChange={setPath} />
            {path === "toll_free" ? (
              <p className="text-sm">Hone picks a toll-free number for your studio. It is used only for your studio&apos;s texts, and clients see it on each one.</p>
            ) : null}
            {path !== "dedicated" ? (
              <div><Button variant="primary" onClick={() => go(2)}>Continue</Button></div>
            ) : (
              <NumberSearch
                country={country}
                areaCode={areaCode}
                onAreaCode={setAreaCode}
                found={found}
                search={search}
                searching={searching}
                taken={taken}
                notice={taken ? refusal : null}
                picked={picked?.phoneNumber ?? null}
                onPick={(candidate) => {
                  setPicked(candidate);
                  go(2);
                }}
              />
            )}
          </>
        ) : null}

        {detailsOpened ? (
          <div hidden={shown !== 2}>
            <form ref={form.ref} onSubmit={form.onSubmit} noValidate data-picker-step="confirm" className="flex flex-col gap-4">
              {path !== "shared" && chosen ? (
                <>
                  <p className="text-sm">
                    {resume ? "Finish setting up " : ""}
                    <strong className="tabular-nums">{chosen.formatted}</strong>
                    {place(chosen) ? <span className="text-fg-muted"> {place(chosen)}</span> : null}
                  </p>
                  <input type="hidden" name="phoneNumber" value={chosen.phoneNumber} />
                  <input type="hidden" name="country" value={resume?.country ?? country} />
                  <input type="hidden" name="areaCode" value={(resume ? resume.areaCode : found.ok ? found.areaCode : null) ?? ""} />
                </>
              ) : null}
              <StudioDetailsFields details={details} onChange={setDetails} errors={form.errors} clear={clear} />
              {options.includes("dedicated") ? (
                <fieldset disabled={path !== "dedicated"} hidden={path !== "dedicated"}>
                  <legend className="sr-only">Your mobile</legend>
                  <TestNumberVerification setupResult={mobileAnswer} missing={form.errors.testDestination} onVerified={onVerified} />
                </fieldset>
              ) : null}
              {texts && path !== "shared" ? <TextKindsFields choice={texts} /> : null}
              <ConsentFields path={path} ticks={ticks[path] ?? {}} onTick={(next) => setTicks({ ...ticks, [path]: next })} errors={form.errors} clear={clear} />
              <LearnMore items={consentDisclosures(path)} />
              {refusal}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" pending={submitting} busyLabel="Saving…">Continue</Button>
                {resume ? null : back(1)}
              </div>
            </form>
          </div>
        ) : null}

        {shown === 3 ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (submitting || !form.ref.current) return;
              const data = new FormData(form.ref.current);
              startTransition(() => submit({ path, saved: resume?.method === "saved", form: data }));
            }}
          >
            <Summary number={chosen?.formatted ?? "Hone shared number"} details={details} />
            {refusal}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" pending={submitting} busyLabel="Sending request…">Request approval</Button>
              {back(2)}
            </div>
          </form>
        ) : null}
      </Card>
    </div>
  );
}

function Summary({ number, details }: { number: string; details: StudioDetails }) {
  const rows = [["Number", number], ["Studio name", details.name.trim()], ["Support contact", details.contact.trim()]] as const;
  return (
    <dl className="flex flex-col divide-y divide-line text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
