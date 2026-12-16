import { createAdminClient } from "@/lib/supabase/admin-server";
import { studioQuestions, withStudioQuestions } from "@/lib/intake/studio-questions";
import { StudioQuestions } from "./StudioQuestions";
import { INTAKE_STEPS as standardSteps, type Question } from "@/lib/intake/questions";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { SectionLabel } from "@/components/ui/section-label";
import { standardSectionLock } from "@/lib/intake/standard-section-locks";

export const metadata = { title: "Intake form preview" };

export default async function IntakePreviewPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return (
      <OwnerOnlyNotice>
        Only studio owners can manage the studio&rsquo;s client forms. To review a
        client&rsquo;s intake or consent, open that client.
      </OwnerOnlyNotice>
    );
  }

  const { data, error } = await createAdminClient()
    .from("studio_intake_questions")
    .select("revision, questions")
    .eq("studio_id", studio.id)
    .maybeSingle();
  const questions = error ? null : studioQuestions(data ? data.questions : []);
  const INTAKE_STEPS = withStudioQuestions(standardSteps, questions ?? []);

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Intake form preview">
        Add, edit and reorder your own questions. Standard health and safety
        questions stay on every intake and show why they are locked.
      </SettingsViewHeading>

      {questions
        ? <StudioQuestions initial={questions} version={data?.revision ?? null} />
        : <p role="alert">Studio questions are unavailable. Only the standard questions are shown.</p>}

      <div
        role="status"
        className="flex flex-col gap-1 rounded-md border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-700/50 dark:bg-blue-950/30 dark:text-blue-100"
      >
        <p className="font-medium">
          Preview mode. No client record will be created.
        </p>
        <p className="text-xs">
          The preview below reflects saved changes for new intakes. To actually send an intake to a
          client, open that client and use &ldquo;Request intake update&rdquo;
          on their profile.
        </p>
      </div>
      <ol className="flex flex-col gap-4">
        {INTAKE_STEPS.map((step, idx) => {
          const requiredCount = step.questions.filter(
            (q) => q.required === true,
          ).length;
          const lock = standardSectionLock(step.id);
          return (
            <li key={step.id}>
              <details
                open={idx === 0}
                className="group rounded-lg border border-neutral-200 dark:border-neutral-800"
              >
                <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
                  <div className="flex flex-col gap-1">
                    <SectionLabel>
                      Step {step.id} of {INTAKE_STEPS.length} &middot;{" "}
                      {step.shortLabel}
                    </SectionLabel>
                    <h3 className="text-base font-medium tracking-tight">
                      {step.title}
                    </h3>
                    <span className="text-xs text-neutral-500">
                      {step.questions.length}{" "}
                      {step.questions.length === 1 ? "question" : "questions"}
                      {requiredCount > 0 && (
                        <> &middot; {requiredCount} required</>
                      )}
                    </span>
                    {lock && (
                      <span data-testid={`intake-lock-${step.id}`} className="mt-1 flex items-start gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                        <svg aria-hidden viewBox="0 0 16 16" className="mt-0.5 size-3.5 shrink-0 fill-current">
                          <path d="M5 7V5a3 3 0 1 1 6 0v2h.5A1.5 1.5 0 0 1 13 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5A1.5 1.5 0 0 1 4.5 7H5Zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2Z" />
                        </svg>
                        <span>
                          <span className="font-medium text-neutral-800 dark:text-neutral-200">Standard questions are locked.</span>{" "}
                          {lock}
                        </span>
                      </span>
                    )}
                  </div>
                  <span
                    aria-hidden
                    className="mt-1 select-none text-neutral-500 transition-transform group-open:rotate-180"
                  >
                    ▾
                  </span>
                </summary>
                <div className="border-t border-neutral-200 px-5 pb-5 pt-4 dark:border-neutral-800">
                  {step.description && (
                    <p className="mb-4 text-sm text-neutral-600 dark:text-neutral-400">
                      {step.description}
                    </p>
                  )}
                  <ul className="flex flex-col gap-5">
                    {step.questions.map((q) => (
                      <li key={q.key}>
                        <QuestionPreview q={q} stepQuestions={step.questions} />
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function QuestionPreview({
  q,
  stepQuestions,
}: {
  q: Question;
  stepQuestions: ReadonlyArray<Question>;
}) {
  const conditional = q.conditional
    ? formatConditional(q.conditional, stepQuestions)
    : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <label className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
          {q.label}
          {q.required && <span className="ml-1 text-red-600">*</span>}
          {q.key.startsWith("studio_") && (
            <span className="ml-2 rounded-sm bg-neutral-100 px-1.5 py-0.5 text-xs font-normal text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
              Your question
            </span>
          )}
        </label>
        {q.helpText && (
          <span className="text-xs text-neutral-500">{q.helpText}</span>
        )}
        {conditional && (
          <span className="text-xs italic text-neutral-500">{conditional}</span>
        )}
      </div>
      <Control q={q} />
      {q.followUpNotesPrompt && (
        <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-3 dark:border-neutral-800 dark:bg-neutral-900">
          <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
            {q.followUpNotesPrompt}
          </span>
          <textarea
            aria-label={q.followUpNotesPrompt}
            disabled
            rows={2}
            placeholder="Client follow-up notes"
            className="min-h-[44px] w-full cursor-not-allowed rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-500 dark:border-neutral-800 dark:bg-neutral-950"
          />
        </div>
      )}
    </div>
  );
}

function Control({ q }: { q: Question }) {
  const baseDisabled =
    "cursor-not-allowed rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900";

  if (q.type === "short_text") {
    return (
      <input
        type="text"
        disabled
        placeholder="Client answer"
        aria-label={q.label}
        className={`min-h-[44px] w-full ${baseDisabled}`}
      />
    );
  }
  if (q.type === "long_text") {
    return (
      <textarea
        disabled
        rows={3}
        placeholder="Client answer"
        aria-label={q.label}
        className={`min-h-[44px] w-full ${baseDisabled}`}
      />
    );
  }
  if (q.type === "date") {
    return (
      <input
        type="date"
        disabled
        aria-label={q.label}
        className={`min-h-[44px] w-full ${baseDisabled}`}
      />
    );
  }
  if (q.type === "yes_no") {
    return (
      <div className="flex gap-2">
        {[
          { v: "yes", label: "Yes" },
          { v: "no", label: "No" },
        ].map((opt) => (
          <span
            key={opt.v}
            className="min-h-[44px] flex-1 cursor-not-allowed rounded-md border border-neutral-200 bg-neutral-50 px-4 py-2 text-center text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900"
          >
            {opt.label}
          </span>
        ))}
      </div>
    );
  }
  if (q.type === "single_select") {
    return (
      <div className="flex flex-col gap-2">
        {(q.options ?? []).map((opt) => (
          <span
            key={opt.value}
            className="min-h-[44px] cursor-not-allowed rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900"
          >
            {opt.label}
          </span>
        ))}
      </div>
    );
  }
  if (q.type === "multi_select") {
    return (
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(q.options ?? []).map((opt) => (
          <span
            key={opt.value}
            className="min-h-[44px] cursor-not-allowed rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900"
          >
            {opt.label}
          </span>
        ))}
      </div>
    );
  }
  if (q.type === "checkbox") {
    return (
      <span className="flex items-start gap-3 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-3 text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900">
        <input
          type="checkbox"
          disabled
          aria-label={q.label}
          className="mt-0.5 h-5 w-5 cursor-not-allowed rounded border-neutral-300"
        />
        <span>{q.label}</span>
      </span>
    );
  }
  return null;
}

function formatConditional(
  rule: { whenKey: string; whenEquals: ReadonlyArray<string> },
  stepQuestions: ReadonlyArray<Question>,
): string {
  const parent = stepQuestions.find((qq) => qq.key === rule.whenKey);
  const parentLabel = parent ? parent.label : rule.whenKey;
  const valueLabels = rule.whenEquals.map((v) => {
    if (parent?.type === "yes_no") {
      return v === "yes" ? "Yes" : v === "no" ? "No" : v;
    }
    const opt = parent?.options?.find((o) => o.value === v);
    return opt?.label ?? v;
  });
  const joined =
    valueLabels.length <= 1
      ? valueLabels.join("")
      : valueLabels.length === 2
        ? valueLabels.join(" or ")
        : `${valueLabels.slice(0, -1).join(", ")}, or ${valueLabels[valueLabels.length - 1]}`;
  return `Shown when "${parentLabel}" is ${joined}.`;
}
