import { startTransition, useEffect, useRef, useState, type FormEvent } from "react";
import type { SetupField, SetupFieldErrors } from "@/lib/sms/sender-picker-copy";

type Answer = { ok: boolean; fieldErrors?: SetupFieldErrors };

export function useSetupForm({ answer, pending, validate, submit }: {
  answer: Answer;
  pending: boolean;
  validate: (form: FormData) => SetupFieldErrors;
  submit: (form: FormData) => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const [seen, setSeen] = useState(answer);
  const [report, setReport] = useState<{ errors: SetupFieldErrors; attempt: number }>({ errors: {}, attempt: 0 });
  if (seen !== answer) {
    setSeen(answer);
    setReport({ errors: answer.ok ? {} : (answer.fieldErrors ?? {}), attempt: report.attempt + 1 });
  }
  useEffect(() => {
    if (report.attempt > 0) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [report.attempt]);

  // Constraint: preventDefault keeps typed values, which React clears after a form action settles.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const errors = validate(form);
    setReport({ errors, attempt: report.attempt + 1 });
    if (Object.keys(errors).length === 0) startTransition(() => submit(form));
  };
  const clear = (...fields: SetupField[]) =>
    setReport((now) => {
      if (!fields.some((f) => now.errors[f])) return now;
      const errors = { ...now.errors };
      for (const f of fields) delete errors[f];
      return { ...now, errors };
    });
  return { ref, errors: report.errors, onSubmit, clear };
}
