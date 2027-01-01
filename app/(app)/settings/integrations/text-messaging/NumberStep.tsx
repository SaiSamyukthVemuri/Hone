"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { PickerActionState, PickerCandidate } from "@/lib/sms/sender-picker-copy";
import { SetupTextField } from "./SetupFormFields";
import { areaCodeErrors } from "./setup-fields";
import { useSetupForm } from "./use-setup-form";

const choiceRow =
  "flex min-h-[44px] cursor-pointer gap-3 rounded-md border border-line p-3 text-sm has-[:checked]:border-current has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring";

export const place = (c: PickerCandidate) => [c.locality, c.region].filter(Boolean).join(", ");

export function PickerCandidates({ candidates, picked = null }: { candidates: PickerCandidate[]; picked?: string | null }) {
  const first = candidates.some((c) => c.phoneNumber === picked) ? picked : candidates[0]?.phoneNumber;
  return (
    <fieldset data-picker-step="choose" className="flex flex-col gap-2">
      <legend className="sr-only">Available numbers</legend>
      {candidates.map((c) => (
        <label key={c.phoneNumber} data-picker-candidate className={`${choiceRow} flex-wrap items-center gap-x-2 has-[:checked]:font-semibold`}>
          <input type="radio" name="phoneNumber" value={c.phoneNumber} required defaultChecked={c.phoneNumber === first} className="size-4 shrink-0" />
          <span className="tabular-nums">{c.formatted}</span>
          {place(c) ? <span className="font-normal text-fg-muted">{place(c)}</span> : null}
        </label>
      ))}
    </fieldset>
  );
}

export function NumberSearch({ country, withAreaCode, areaCode, onAreaCode, found, search, searching, taken, notice, picked, onPick }: {
  country: "US" | "CA";
  withAreaCode: boolean;
  areaCode: string;
  onAreaCode: (areaCode: string) => void;
  found: PickerActionState;
  search: (form: FormData) => void;
  searching: boolean;
  taken: string | null;
  notice: ReactNode;
  picked: string | null;
  onPick: (candidate: PickerCandidate) => void;
}) {
  const { ref, errors, onSubmit, clear } = useSetupForm({ answer: found, pending: searching, validate: areaCodeErrors, submit: search });
  const candidates = found.ok ? (found.candidates ?? []).filter((c) => c.phoneNumber !== taken) : [];
  return (
    <div className="flex flex-col gap-4">
      <form ref={ref} action={search} onSubmit={onSubmit} noValidate data-picker-step="search" className="flex flex-col gap-3">
        <input type="hidden" name="country" value={country} />
        {withAreaCode && country === "CA" ? (
          <SetupTextField
            label="Area code"
            hint="Optional."
            name="areaCode"
            inputMode="numeric"
            maxLength={3}
            value={areaCode}
            error={errors.areaCode}
            onChange={(e) => {
              onAreaCode(e.target.value);
              clear("areaCode");
            }}
          />
        ) : null}
        <div><Button type="submit" variant={candidates.length > 0 ? "secondary" : "primary"} pending={searching} busyLabel="Searching…">Find numbers</Button></div>
      </form>
      {found.message ? <p role={found.ok ? "status" : "alert"} className="text-sm">{found.message}</p> : null}
      {notice}
      {candidates.length > 0 ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("phoneNumber");
            const candidate = candidates.find((c) => c.phoneNumber === value);
            if (candidate) onPick(candidate);
          }}
        >
          <PickerCandidates candidates={candidates} picked={picked} />
          <div><Button type="submit" variant="primary">Continue</Button></div>
        </form>
      ) : null}
      {found.ok && found.hasMore ? (
        <form action={search}>
          <input type="hidden" name="country" value={country} />
          <input type="hidden" name="page" value={(found.page ?? 0) + 1} />
          <input type="hidden" name="areaCode" value={found.areaCode ?? ""} />
          <Button type="submit" variant="quiet" pending={searching} busyLabel="Loading…">Show more numbers</Button>
        </form>
      ) : null}
    </div>
  );
}
