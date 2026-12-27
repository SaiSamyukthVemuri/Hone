export function ClinicalCautionBox({
  text,
  title = "Clinical caution · Allergies",
  testId = "profile-clinical-caution",
  bare = false,
}: {
  text: string;
  title?: string;
  testId?: string;
  bare?: boolean;
}) {
  return (
    <section
      data-testid={testId}
      className={bare
        ? "rounded-md border border-rose-300 bg-rose-50 px-3 py-2.5 dark:border-rose-700 dark:bg-rose-950/30"
        : "rounded-lg border border-rose-300 bg-rose-50 p-4 dark:border-rose-700 dark:bg-rose-950/30"}
    >
      <h2 className="text-[13px] font-semibold text-rose-800 dark:text-rose-300">{title}</h2>
      <p className="mt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-rose-900 dark:text-rose-100">{text}</p>
    </section>
  );
}
