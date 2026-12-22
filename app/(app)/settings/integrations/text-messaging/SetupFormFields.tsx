"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import type { SetupField, SetupFieldErrors } from "@/lib/sms/sender-picker-copy";
import { buildBookingConfirmationSms } from "@/lib/sms/templates";

export type FieldProps = { errors: SetupFieldErrors; clear: (...fields: SetupField[]) => void };

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return <p id={id} role="alert" className="text-sm text-danger-fg">{children}</p>;
}

export function SetupTextField({ label, hint, error, ...input }: { label: string; hint: string; error?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "className">) {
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

export function SetupCheckbox({ name, error, invalid = Boolean(error), describedBy, onChange, children }: {
  name: string;
  error?: string;
  invalid?: boolean;
  describedBy?: string;
  onChange: () => void;
  children: ReactNode;
}) {
  const errorId = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-[44px] items-start gap-3 py-2 text-sm">
        <input
          type="checkbox"
          name={name}
          value="yes"
          required
          onChange={onChange}
          aria-invalid={invalid || undefined}
          aria-describedby={error ? errorId : describedBy}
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
    <figure data-testid="text-preview" className="flex flex-col gap-1.5">
      <figcaption className="text-sm font-medium">How a text will look</figcaption>
      <p className="whitespace-pre-wrap break-words rounded-md border border-line bg-surface-sunken p-3 text-sm">
        {buildBookingConfirmationSms({ studioName: name.trim() || "Your short name", ...EXAMPLE_VISIT })}
      </p>
      <p className="text-xs text-fg-muted">An example. Real texts can also carry links to your intake form and to manage the visit.</p>
    </figure>
  );
}

const CONTACT_COPY = {
  own: {
    hint: "An email address or phone number. Anyone who texts HELP to your studio's number is shown it. Don't use a personal mobile number: it would be shown publicly.",
    confirm: "Use this name in my studio's texts, and show this support contact to anyone who texts HELP.",
  },
  shared: {
    hint: "An email address or phone number clients can use to reach your studio, since they cannot reply to its texts. Don't use a personal mobile number.",
    confirm: "Use this name in my studio's texts, and record this as my studio's public support contact.",
  },
} as const;

export type StudioDetailsPrefill = { displayName: string | null; helpContact: string | null };

export function StudioDetailsFields({ sending, prefill, errors, clear }: { sending: keyof typeof CONTACT_COPY; prefill: StudioDetailsPrefill } & FieldProps) {
  const [name, setName] = useState(prefill.displayName ?? "");
  const copy = CONTACT_COPY[sending];
  return (
    <fieldset className="flex flex-col gap-3" data-picker-identity>
      <legend className="mb-2 text-sm font-medium">How your texts introduce your studio</legend>
      <SetupTextField
        label="Short name for texts"
        hint="Up to 30 characters. Clients see it in every text, so they know it is from you."
        name="smsDisplayName"
        required
        maxLength={30}
        autoComplete="organization"
        value={name}
        error={errors.smsDisplayName}
        onChange={(e) => {
          setName(e.target.value);
          clear("smsDisplayName");
        }}
      />
      <TextPreview name={name} />
      <SetupTextField
        label="Support contact for texts"
        hint={copy.hint}
        name="helpContact"
        required
        defaultValue={prefill.helpContact ?? undefined}
        error={errors.helpContact}
        onChange={() => clear("helpContact")}
      />
      <SetupCheckbox name="confirmIdentity" error={errors.confirmIdentity} onChange={() => clear("confirmIdentity")}>{copy.confirm}</SetupCheckbox>
    </fieldset>
  );
}
