"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import type { PickerActionState, PickerCandidate } from "@/lib/sms/sender-picker-copy";
import type { SetupPath } from "@/lib/sms/setup-consent";
import { SetupTextField } from "./SetupFormFields";
import { areaCodeErrors } from "./setup-fields";
import { useSetupForm } from "./use-setup-form";

const OPTION: Record<Exclude<SetupPath, "toll_free">, { title: string; detail: string }> = {
  shared: { title: "Hone shared number", detail: "Start texting using Hone's Canadian number." },
  dedicated: { title: "Dedicated number", detail: "Choose a number exclusively for your studio." },
};

const choiceRow =
  "flex min-h-[44px] cursor-pointer gap-3 rounded-md border border-line p-3 text-sm has-[:checked]:border-current has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring";

function OptionText({ path, recommended = false }: { path: Exclude<SetupPath, "toll_free">; recommended?: boolean }) {
  return (
    <span className="flex flex-col gap-1 text-sm">
      <span className="flex flex-wrap items-center gap-2 font-medium">
        {OPTION[path].title}
        {recommended ? <StatusPill tone="success">Recommended</StatusPill> : null}
      </span>
      <span className="text-fg-muted">{OPTION[path].detail}</span>
    </span>
  );
}

export function NumberChoice({ options, path, onChange }: { options: readonly SetupPath[]; path: SetupPath; onChange: (path: SetupPath) => void }) {
  if (path === "toll_free") return null;
  if (options.length === 1) return <OptionText path={path} />;
  return (
    <fieldset data-testid="number-choice" className="flex flex-col gap-3">
      <legend className="sr-only">Choose your number</legend>
      {options.map((option) =>
        option === "toll_free" ? null : (
          <label key={option} className={`${choiceRow} items-start`}>
            <input type="radio" name="numberChoice" value={option === "shared" ? "shared" : "own"} checked={path === option} onChange={() => onChange(option)} className="mt-0.5 size-4 shrink-0" />
            <OptionText path={option} recommended={option === "shared"} />
          </label>
        ),
      )}
    </fieldset>
  );
}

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

export function NumberSearch({ country, areaCode, onAreaCode, found, search, searching, taken, notice, picked, onPick }: {
  country: "US" | "CA";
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
        {country === "CA" ? (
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
