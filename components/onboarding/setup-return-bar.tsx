"use client";

import { usePathname, useSearchParams } from "next/navigation";

import { useHasUnsavedChanges } from "@/components/settings/unsaved-changes";
import { isSetupStepKey, SETUP_PARAM, SETUP_STEP_TITLE } from "@/lib/onboarding/setup-guide";
import { SetupActionForm } from "./setup-action-form";

export function SetupReturnBar() {
  const path = usePathname();
  const key = useSearchParams().get(SETUP_PARAM);
  const hasUnsavedChanges = useHasUnsavedChanges();
  if (!isSetupStepKey(key)) return null;
  return (
    <section aria-label="Studio setup" data-testid="setup-return-bar" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-sunken px-4 py-3">
      <p className="min-w-0 text-sm">
        <span className="font-medium">Studio setup: {SETUP_STEP_TITLE[key]}.</span>{" "}
        <span className="text-fg-muted">Save your changes, then go on.</span>
      </p>
      <SetupActionForm
        key={`${key}:${path}`}
        variant="secondary"
        from={{ key, path }}
        hold={() => (hasUnsavedChanges() ? "You have unsaved changes. Save them first." : null)}
      >
        Next step
      </SetupActionForm>
    </section>
  );
}
