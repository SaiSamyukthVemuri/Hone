import type { ReactNode } from "react";
import { ClinicalCautionBox } from "@/components/clinical-caution-box";
import styles from "./workspace.module.css";

export function ChartWarnings({ allergies, lastVisitCautions, children = null }: {
  allergies: string | null | undefined;
  lastVisitCautions: readonly string[] | "unavailable";
  children?: ReactNode;
}) {
  const allergyText = allergies === undefined
    ? "Could not load allergies on file. Reload to try again."
    : allergies?.trim();
  const cautionText = lastVisitCautions === "unavailable"
    ? "Could not load cautions from the last visit. Reload to try again."
    : lastVisitCautions.join("\n");
  if (!allergyText && !cautionText && !children) return null;
  return (
    <div data-testid="chart-warnings" className={`${styles.warnings} ${allergyText || cautionText ? "" : styles.notesOnly} flex min-w-0 basis-full flex-col gap-2`}>
      {allergyText && <ClinicalCautionBox text={allergyText} testId="chart-allergies" />}
      {cautionText && (
        <ClinicalCautionBox title="Clinical caution · Watch today" text={cautionText} testId="previous-treatment-cautions" />
      )}
      {children}
    </div>
  );
}
