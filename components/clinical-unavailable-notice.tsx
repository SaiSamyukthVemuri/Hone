import type { ReactNode } from "react";

export const CLINICAL_UNAVAILABLE_HEADLINE =
  "Clinical history could not be loaded.";

export function ClinicalUnavailableNotice({
  testId,
  children,
}: {
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="rounded-lg border border-dashed border-amber-300 px-5 py-4 text-sm text-amber-900 dark:border-amber-800 dark:text-amber-200"
    >
      <p>{CLINICAL_UNAVAILABLE_HEADLINE}</p>
      <p className="mt-1.5 text-xs">
        This is not a statement that none is recorded. Reload before treating,
        and open the session record directly if you need it now.
      </p>
      {children}
    </div>
  );
}
