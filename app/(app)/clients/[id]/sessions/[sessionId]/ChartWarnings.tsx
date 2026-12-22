import { ClinicalCautionBox } from "@/components/clinical-caution-box";
import styles from "./workspace.module.css";

export function ChartWarnings({ allergies, lastVisitCautions }: {
  allergies: string | null | undefined;
  lastVisitCautions: readonly string[] | "unavailable";
}) {
  const allergyText = allergies === undefined
    ? "Could not load allergies on file. Reload to try again."
    : allergies?.trim();
  const cautionText = lastVisitCautions === "unavailable"
    ? "Could not load cautions from the last visit. Reload to try again."
    : lastVisitCautions.join("\n");
  if (!allergyText && !cautionText) return null;
  return (
    <div data-testid="chart-warnings" className={`${styles.warnings} flex min-w-0 basis-full flex-col gap-2 lg:order-1`}>
      {allergyText && <ClinicalCautionBox text={allergyText} testId="chart-allergies" />}
      {cautionText && (
        <ClinicalCautionBox title="Clinical caution · Watch today" text={cautionText} testId="previous-treatment-cautions" />
      )}
    </div>
  );
}
