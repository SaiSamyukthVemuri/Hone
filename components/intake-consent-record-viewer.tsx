import type { IntakeConsentFormView } from "@/lib/intake/consent-forms";

export function IntakeConsentRecordViewer({
  form,
  label,
}: {
  form: IntakeConsentFormView;
  label: string;
}) {
  return (
    <details className="mt-1" data-testid="intake-consent-record-disclosure">
      <summary className="cursor-pointer text-[11px] font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900 dark:text-blue-300">
        {label}
      </summary>
      <div className="mt-2 flex flex-col gap-2 [font-synthesis-weight:auto] rounded-md border border-neutral-300 bg-white p-3 text-sm dark:border-neutral-700 dark:bg-neutral-950">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-semibold text-neutral-900 dark:text-neutral-100">
            {form.titleSnapshot}
          </p>
          <p className="text-xs text-neutral-500">v{form.templateVersion}</p>
        </div>
        {form.responseLabelSnapshot && (
          <p className="text-neutral-700 dark:text-neutral-300">
            {form.responseLabelSnapshot}
          </p>
        )}
        <p
          data-testid="intake-consent-record-body"
          className="whitespace-pre-wrap break-words text-neutral-700 dark:text-neutral-300"
        >
          {form.bodySnapshot}
        </p>
      </div>
    </details>
  );
}
