"use client";

import { TestNumberVerification } from "./TestNumberVerification";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PICKER_IDLE, type PickerCandidate, type PickerResume } from "@/lib/sms/sender-picker-copy";
import { isTollFreeNumber } from "@/lib/sms/sender-status";
import {
  connectSenderNumberAction,
  retrySavedSenderNumberAction,
  searchSenderNumbersAction,
  selectSenderNumberAction,
} from "./actions";
import {
  PickerCandidates,
  PickerConfirm,
  PickerConsentFields,
  PickerIdentityFields,
  PickerIncluded,
  PickerResult,
  PickerSubmit,
} from "./SenderPickerSteps";


const COUNTRY_NAME: Record<"US" | "CA", string> = { US: "United States", CA: "Canada" };

function ConfirmedCountry({ country }: { country: "US" | "CA" }) {
  return (
    <p className="text-sm" data-picker-country={country}>
      <input type="hidden" name="country" value={country} />
      Country: <strong>{COUNTRY_NAME[country]}</strong>, your studio&apos;s confirmed country.
    </p>
  );
}

export function CountryNotConfirmed() {
  return (
    <p data-picker-step="country-not-confirmed" className="text-sm">
      Your studio&apos;s country is not confirmed yet, so texting cannot be set up. Contact Hone support to confirm it; the
      number and its verification follow that country.
    </p>
  );
}

export function SenderPicker({
  country,
  identityPrefill,
  resume: resumeProp = null,
}: {
  country: "US" | "CA" | null;
  identityPrefill: { displayName: string | null; helpContact: string | null };
  resume?: PickerResume | null;
}) {
  const identityFields = (
    <PickerIdentityFields displayNamePrefill={identityPrefill.displayName} helpContactPrefill={identityPrefill.helpContact} />
  );
  const [selected, select, selecting] = useActionState(selectSenderNumberAction, PICKER_IDLE);
  const taken = selected.ok ? null : (selected.taken ?? null);
  const resume = resumeProp && resumeProp.phoneNumber !== taken ? resumeProp : null;
  const [connectNumber, setConnectNumber] = useState("");
  const connectTollFree = isTollFreeNumber(asNanpE164(resume?.phoneNumber ?? connectNumber));
  const saved = resume?.method === "saved";
  const [mode, setMode] = useState<"select" | "connect" | null>(resumeProp ? null : "select");
  const currentMode = saved ? "connect" : (mode ?? (resume ? null : "select"));
  const [selectedCandidate, setChosen] = useState<PickerCandidate | null>(null);
  const chosen = resume
    ? { phoneNumber: resume.phoneNumber, formatted: resume.phoneNumber, locality: null, region: null }
    : selectedCandidate && selectedCandidate.phoneNumber !== taken ? selectedCandidate : null;
  const [found, search, searching] = useActionState(searchSenderNumbersAction, PICKER_IDLE);
  const [connected, connect, connecting] = useActionState(saved ? retrySavedSenderNumberAction : connectSenderNumberAction, PICKER_IDLE);
  const candidates = found.ok ? (found.candidates ?? []).filter((c) => c.phoneNumber !== taken) : [];
  const page = found.ok ? (found.page ?? 0) : 0;

  return (
    <div data-testid="sender-picker" className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">Set up the sending number</h3>
      {resume ? <p className="text-sm">Continue setup for <strong>{resume.phoneNumber}</strong>.</p> : null}
      {!saved ? (
        <div role="group" aria-label="How to set up the number" className="flex flex-wrap gap-2">
          <Button variant={mode === "select" ? "primary" : "secondary"} aria-pressed={mode === "select"} onClick={() => setMode("select")}>
            {resume ? "Continue choosing this number" : "Choose a new number"}
          </Button>
          <Button variant={mode === "connect" ? "primary" : "secondary"} aria-pressed={mode === "connect"} onClick={() => setMode("connect")}>
            {resume ? "Continue connecting this number" : "Connect an existing number"}
          </Button>
        </div>
      ) : null}

      {country === null && !resume ? <CountryNotConfirmed /> : null}

      {country !== null && currentMode === "select" && !chosen ? (
        <>
          <form action={search} data-picker-step="search" className="flex flex-col gap-3">
            <ConfirmedCountry country={country} />
            {country === "CA" ? (
              <FieldLabel label="Area code" hint="Optional. Leave blank to see any available number.">
                <input name="areaCode" inputMode="numeric" pattern="[0-9]{2,5}" className={fieldControlClass()} />
              </FieldLabel>
            ) : (
              <p className="text-sm">Hone offers standard toll-free numbers. Choosing one buys nothing until you confirm it.</p>
            )}
            <Button type="submit" pending={searching} busyLabel="Searching…">Find numbers</Button>
            <PickerResult state={found} />
          </form>
          {taken ? <PickerResult state={selected} /> : null}
          {candidates.length > 0 ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const value = new FormData(e.currentTarget).get("phoneNumber");
                setChosen(candidates.find((c) => c.phoneNumber === value) ?? null);
              }}
            >
              <PickerCandidates candidates={candidates} />
              <Button type="submit">Review this number</Button>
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
      ) : null}

      {currentMode === "select" && chosen && (found.ok || resume) ? (
        <form action={select} className="flex flex-col gap-3">
          <PickerConfirm
            candidate={chosen}
            country={resume?.country ?? country ?? ""}
            areaCode={resume ? resume.areaCode : found.ok ? (found.areaCode ?? null) : null}
            pending={selecting}
            onBack={resume ? undefined : () => setChosen(null)}
            testNumber={<TestNumberVerification setupResult={selected} />}
            identity={identityFields}
          />
          {taken ? null : <PickerResult state={selected} />}
        </form>
      ) : null}

      {currentMode === "connect" ? (
        <form action={connect} className="flex flex-col gap-3">
          {!saved ? (
            <>
              {resume ? (
                <>
                  <input type="hidden" name="country" value={resume.country} />
                  <input type="hidden" name="phoneNumber" value={resume.phoneNumber} />
                </>
              ) : (
                <>
                  {country ? <ConfirmedCountry country={country} /> : null}
                  <FieldLabel label="Existing number" required hint="The number Hone already holds for your studio.">
                    <input name="phoneNumber" type="tel" required value={connectNumber} onChange={(event) => setConnectNumber(event.target.value)} className={fieldControlClass()} />
                  </FieldLabel>
                </>
              )}
              <FieldLabel label="Messaging service ID" required hint="Starts with MG. Hone support gives you this.">
                <input name="messagingServiceSid" required pattern="MG[0-9a-fA-F]{32}" className={fieldControlClass()} />
              </FieldLabel>
            </>
          ) : null}
          <PickerIncluded />
          {identityFields}
          <PickerConsentFields key={connectTollFree ? "toll-free" : "local"} tollFree={connectTollFree} />
          {connectTollFree ? null : <TestNumberVerification setupResult={connected} />}
          <PickerSubmit pending={connecting} label={saved ? "Retry this number" : "Connect this number"} busyLabel={saved ? "Retrying…" : "Connecting…"} />
          <PickerResult state={connected} />
        </form>
      ) : null}
    </div>
  );
}

function asNanpE164(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
