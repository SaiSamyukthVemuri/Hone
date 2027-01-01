"use client";

import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import type { SetupField, SetupFieldErrors } from "@/lib/sms/sender-picker-copy";
import { consentNotes, SETUP_CONSENT, type SetupPath } from "@/lib/sms/setup-consent";
import { SMS_DISPLAY_NAME_MAX } from "@/lib/sms/sms-identity";
import { buildBookingConfirmationSms } from "@/lib/sms/templates";

export type FieldProps = { errors: SetupFieldErrors; clear: (...fields: SetupField[]) => void };

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return <p id={id} role="alert" className="text-sm text-danger-fg">{children}</p>;
}

export function SetupTextField({ label, hint, error, ...input }: { label: string; hint?: string; error?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "className">) {
  const errorId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <FieldLabel label={label} required={input.required} hint={hint}>
        <input {...input} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} className={fieldControlClass()} />
      </FieldLabel>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

function SetupCheckbox({ name, checked, error, onChange, children }: { name: ConsentBox; checked: boolean; error?: string; onChange: (checked: boolean) => void; children: ReactNode }) {
  const errorId = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-[44px] items-start gap-3 py-2 text-sm">
        <input
          type="checkbox"
          name={name}
          value="yes"
          required
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="mt-0.5 size-4 shrink-0"
        />
        <span>{children}</span>
      </label>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

const EXAMPLE_VISIT = { startsAt: new Date("2026-03-10T18:00:00Z"), timezone: "America/Toronto", intakeUrl: null, manageUrl: null };

function TextPreview({ name }: { name: string }) {
  return (
    <figure data-testid="text-preview" className="flex flex-col gap-1">
      <figcaption className="text-xs text-fg-muted">Example text</figcaption>
      <p className="w-fit max-w-sm whitespace-pre-wrap break-words rounded-2xl rounded-bl-sm bg-surface-sunken px-3 py-2 text-sm">
        {buildBookingConfirmationSms({ studioName: name.trim() || "Your studio", replyPolicy: "managed", ...EXAMPLE_VISIT })}
      </p>
    </figure>
  );
}

export type StudioDetailsPrefill = { displayName: string | null; helpContact: string | null };
export type StudioDetails = { name: string; contact: string };

export function StudioDetailsFields({ details, onChange, errors, clear }: { details: StudioDetails; onChange: (next: StudioDetails) => void } & FieldProps) {
  return (
    <div className="flex flex-col gap-4" data-picker-identity>
      <SetupTextField
        label="Studio name"
        name="smsDisplayName"
        required
        maxLength={SMS_DISPLAY_NAME_MAX}
        hint={details.name ? undefined : `Up to ${SMS_DISPLAY_NAME_MAX} characters.`}
        autoComplete="organization"
        value={details.name}
        error={errors.smsDisplayName}
        onChange={(e) => {
          onChange({ ...details, name: e.target.value });
          clear("smsDisplayName");
        }}
      />
      <SetupTextField
        label="Support email or phone"
        name="helpContact"
        required
        hint="Clients can see this. Don't use a personal mobile."
        value={details.contact}
        error={errors.helpContact}
        onChange={(e) => {
          onChange({ ...details, contact: e.target.value });
          clear("helpContact");
        }}
      />
      <TextPreview name={details.name} />
    </div>
  );
}

const SMS_TERMS = "SMS Terms";

function Statement({ children }: { children: string }) {
  const at = children.indexOf(SMS_TERMS);
  if (at === -1) return children;
  return (
    <>
      {children.slice(0, at)}
      <a href="/sms-terms" target="_blank" rel="noreferrer" className="underline">{SMS_TERMS}</a>
      {children.slice(at + SMS_TERMS.length)}
    </>
  );
}

export type ConsentBox = "consentClientsOptIn" | "consentTestText";
export type ConsentTicks = Partial<Record<ConsentBox, boolean>>;

// Constraint: the statements come from the same constant the server records, never from copy typed here.
export function ConsentFields({ path, ticks, onTick, errors, clear }: { path: SetupPath; ticks: ConsentTicks; onTick: (ticks: ConsentTicks) => void } & FieldProps) {
  const consent = SETUP_CONSENT[path];
  const boxes: ReadonlyArray<readonly [ConsentBox, string]> = [
    ["consentClientsOptIn", consent.clientsOptIn.statement],
    ["consentTestText", consent.second.statement],
  ];
  return (
    <fieldset className="flex flex-col">
      <legend className="sr-only">Please confirm</legend>
      <input type="hidden" name="consentVersion" value={consent.version} />
      {boxes.map(([name, statement]) => (
        <SetupCheckbox
          key={name}
          name={name}
          checked={ticks[name] === true}
          error={errors[name]}
          onChange={(checked) => {
            onTick({ ...ticks, [name]: checked });
            clear(name);
          }}
        >
          <Statement>{statement}</Statement>
        </SetupCheckbox>
      ))}
      {consentNotes(path).map((note) => <p key={note} data-testid="consent-note" className="text-sm text-fg-muted">{note}</p>)}
    </fieldset>
  );
}
