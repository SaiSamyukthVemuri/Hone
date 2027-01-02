"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { questionnaireForRow, QUESTIONNAIRE_UNAVAILABLE } from "@/lib/intake/questionnaire";
import { useRouter } from "next/navigation";
import {
  stepById,
  validateVisibleAnswers,
  visibleQuestionsForStep,
  type Step,
} from "@/lib/intake/questions";
import {
  INTAKE_CONSENT_RESPONSES,
  type IntakeConsentResponse,
} from "@/lib/intake/consent-forms";
import { IntakeQuestionField } from "@/components/intake/intake-question-field";
import { firstInvalid, revealField, revealTop } from "@/lib/forms/reveal-first-invalid";
import {
  buildIntakeConsentClaims,
  findIncompleteConsentForms,
  IntakeConsentForms,
  type RenderedConsentForm,
} from "./IntakeConsentForms";
import { LOST_REQUEST_FAILURE, lostResponse } from "@/lib/actions/action-result";
import { saveIntakeStepAction, submitIntakeAction, type SaveResult } from "./actions";

type Responses = Record<string, unknown>;
type Reveal = { to: { field: string } | "top"; n: number };

const NO_KEYS: readonly string[] = [];

type Props = {
  questionnaireSnapshot: unknown;
  token: string;
  studioName: string;
  initialStep: number;
  initialResponses: Responses;
  initialRevision: string | null;
  alreadySubmitted: boolean;
  consentForms: RenderedConsentForm[];
  submittedHref?: string;
  onDeferredChange?: (payload: { expectedRevision: string | null; responses: Responses }) => void;
  hiddenKeys?: readonly string[];
};

export function IntakeWizard({
  questionnaireSnapshot,
  token,
  studioName,
  initialStep,
  initialResponses,
  initialRevision,
  alreadySubmitted,
  consentForms,
  submittedHref = "/intake/thank-you",
  onDeferredChange,
  hiddenKeys = NO_KEYS,
}: Props) {
  const catalogue = useMemo(() => questionnaireForRow(questionnaireSnapshot), [questionnaireSnapshot]);
  const INTAKE_STEPS = catalogue.steps;
  const TOTAL_STEPS = INTAKE_STEPS.length;
  const CONSENT_PHASE = TOTAL_STEPS + 1;
  const router = useRouter();
  const [revision, setRevision] = useState(initialRevision);
  const [conflict, setConflict] = useState(false);
  const [step, setStep] = useState(
    Math.min(Math.max(initialStep, 1), TOTAL_STEPS),
  );
  const [responses, setResponses] = useState<Responses>(initialResponses);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savingError, setSavingError] = useState<string | null>(null);
  const [isPending, startTransition] = useSubmissionTransition();
  const [reviewed, setReviewed] = useState<
    Record<string, Pick<RenderedConsentForm, "formType" | "renderedTemplateHash"> & { response: IntakeConsentResponse }>
  >({});
  const consentAnswers: Record<string, IntakeConsentResponse> = {};
  for (const form of consentForms) {
    const saved = reviewed[form.templateId];
    if (!form.portalCompletion && form.renderedTemplateHash && saved?.formType === form.formType &&
        saved.renderedTemplateHash === form.renderedTemplateHash) {
      consentAnswers[form.templateId] = saved.response;
    }
  }
  const [consentErrors, setConsentErrors] = useState<Record<string, string>>({});
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!reveal) return;
    if (reveal.to === "top") {
      if (topRef.current && headingRef.current) revealTop(topRef.current, headingRef.current);
    } else revealField(reveal.to.field);
  }, [reveal]);

  const revealNext = (to: Reveal["to"]) => setReveal((prev) => ({ to, n: (prev?.n ?? 0) + 1 }));
  const showStep = (next: number) => {
    setStep(next);
    revealNext("top");
  };

  const hasConsentPhase = consentForms.length > 0;
  const lastPhase = hasConsentPhase ? CONSENT_PHASE : TOTAL_STEPS;

  function withConsentClaims(base: Responses): Responses {
    if (!hasConsentPhase) return base;
    return {
      ...base,
      [INTAKE_CONSENT_RESPONSES.id]: {
        version: INTAKE_CONSENT_RESPONSES.version,
        forms: buildIntakeConsentClaims(consentForms, consentAnswers),
      },
    };
  }

  function outbound(): Responses {
    return withConsentClaims(responses);
  }

  function setConsentAnswer(
    templateId: string,
    response: IntakeConsentResponse | null,
  ) {
    const form = consentForms.find((f) => f.templateId === templateId);
    if (!form || form.portalCompletion) return;
    setReviewed((prev) => {
      const next = { ...prev };
      if (response === null) delete next[templateId];
      else next[templateId] = {
        formType: form.formType,
        renderedTemplateHash: form.renderedTemplateHash,
        response,
      };
      return next;
    });
    setConsentErrors((prev) => {
      if (!prev[templateId]) return prev;
      const next = { ...prev };
      delete next[templateId];
      return next;
    });
  }

  const onConsentPhase = step === CONSENT_PHASE;
  const current: Step | undefined = stepById(step, INTAKE_STEPS);

  const askedOnStep = (stepId: number) =>
    visibleQuestionsForStep(stepId, responses, INTAKE_STEPS).filter((q) => !hiddenKeys.includes(q.key));
  const visibleQuestions = askedOnStep(step);

  if (catalogue.kind === "invalid") return <p>{QUESTIONNAIRE_UNAVAILABLE}</p>;

  if (alreadySubmitted) {
    return (
      <div className="rounded-lg border border-neutral-200 bg-white p-6 text-sm leading-relaxed text-neutral-700">
        <p>
          Your intake has already been submitted. Thank you. If you need to
          update anything, contact {studioName} directly.
        </p>
      </div>
    );
  }
  if (!current && !onConsentPhase) return null;

  function setValue(key: string, value: unknown) {
    setResponses((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function save(action: () => Promise<SaveResult>, onSaved: () => void) {
    startTransition(async () => {
      const result: SaveResult = await action().catch(lostResponse(LOST_REQUEST_FAILURE));
      if (!result.ok) {
        setSavingError(result.error);
        setConflict(result.code === "conflict" || result.code === "terminal");
        return;
      }
      setRevision(result.revision);
      onSaved();
    });
  }

  function goBack() {
    if (step <= 1) return;
    const nextStep = step - 1;
    setSavingError(null);
    save(
      () => saveIntakeStepAction({
        token,
        expectedRevision: revision,
        step: Math.min(nextStep, TOTAL_STEPS),
        responses: outbound(),
      }),
      () => showStep(nextStep),
    );
  }

  function showErrors(stepErrors: Record<string, string>, questions: ReadonlyArray<{ key: string }>) {
    setErrors(stepErrors);
    const key = firstInvalid(questions.map((q) => q.key), stepErrors);
    if (key) revealNext({ field: key });
  }

  function firstIncompleteStep(): { stepId: number; stepErrors: Record<string, string>; questions: ReadonlyArray<{ key: string }> } | null {
    for (const s of INTAKE_STEPS) {
      const questions = askedOnStep(s.id);
      const stepErrors = validateVisibleAnswers(questions, responses, Date.now());
      if (Object.keys(stepErrors).length > 0) return { stepId: s.id, stepErrors, questions };
    }
    return null;
  }

  function submit() {
    const incomplete = firstIncompleteStep();
    if (incomplete) {
      setStep(incomplete.stepId);
      showErrors(incomplete.stepErrors, incomplete.questions);
      return;
    }
    if (onDeferredChange) {
      onDeferredChange({ expectedRevision: revision, responses: outbound() });
      return;
    }
    save(
      () => submitIntakeAction({ token, expectedRevision: revision, responses: outbound() }),
      () => router.push(submittedHref),
    );
  }

  function goNext() {
    if (step === CONSENT_PHASE) {
      const incomplete = findIncompleteConsentForms(
        consentForms,
        consentAnswers,
      );
      if (Object.keys(incomplete).length > 0) {
        setConsentErrors(incomplete);
        const id = firstInvalid(consentForms.map((f) => f.templateId), incomplete);
        if (id) revealNext({ field: `consent-form-${id}` });
        return;
      }
      setConsentErrors({});
      setSavingError(null);
      submit();
      return;
    }

    const stepErrors = validateVisibleAnswers(
      visibleQuestions,
      responses,
      Date.now(),
    );
    if (Object.keys(stepErrors).length > 0) {
      showErrors(stepErrors, visibleQuestions);
      return;
    }
    setErrors({});
    setSavingError(null);

    if (step < lastPhase) {
      const nextStep = step + 1;
      save(
        () => saveIntakeStepAction({
          token,
          expectedRevision: revision,
          step: Math.min(nextStep, TOTAL_STEPS),
          responses: outbound(),
        }),
        () => showStep(nextStep),
      );
      return;
    }

    submit();
  }

  return (
    <div ref={topRef} data-intake-top className="flex scroll-mt-4 flex-col gap-6">
      <StepIndicator steps={INTAKE_STEPS} currentStep={step} showConsent={hasConsentPhase} />

      <div>
        <h2 ref={headingRef} tabIndex={-1} className="text-[24px] font-semibold leading-tight tracking-tight focus-visible:outline-hidden">
          {onConsentPhase ? "Consent forms" : current!.title}
        </h2>
        {onConsentPhase ? (
          <p className="mt-2 text-sm text-neutral-600">
            Please read {studioName}&apos;s forms below and complete each one.
          </p>
        ) : (
          current!.description && (
            <p className="mt-2 text-sm text-neutral-600">
              {current!.description}
            </p>
          )
        )}
      </div>

      <fieldset disabled={isPending} className="min-w-0">
        {onConsentPhase ? (
          <IntakeConsentForms
            forms={consentForms}
            answers={consentAnswers}
            onChange={setConsentAnswer}
            errors={consentErrors}
          />
        ) : (
          <div className="flex flex-col gap-5">
            {visibleQuestions.map((q) => (
              <IntakeQuestionField
                noneValue={catalogue.noneValue}
                key={q.key}
                q={q}
                value={responses[q.key]}
                notesValue={responses[`${q.key}_notes`]}
                onChange={(v) => setValue(q.key, v)}
                onNotesChange={(v) => setValue(`${q.key}_notes`, v)}
                error={errors[q.key]}
              />
            ))}
          </div>
        )}
      </fieldset>

      {conflict && (
        <button type="button" className="text-sm underline" onClick={() => window.location.reload()}>
          Discard my unsaved draft and reload saved answers
        </button>
      )}
      {savingError && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          {savingError}
        </p>
      )}

      <div className="flex items-center justify-between gap-3 pt-3">
        <button
          type="button"
          onClick={goBack}
          disabled={step <= 1 || isPending || conflict}
          className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 disabled:opacity-40"
        >
          Back
        </button>
        <button
          type="button"
          onClick={goNext}
          disabled={isPending || conflict}
          className="min-h-[44px] rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60"
        >
          {isPending
            ? "Saving..."
            : step === lastPhase
              ? onDeferredChange ? "Continue to review" : "Submit intake"
              : "Continue"}
        </button>
      </div>
    </div>
  );
}

function StepIndicator({
  steps: INTAKE_STEPS,
  currentStep,
  showConsent,
}: {
  steps: ReadonlyArray<Step>;
  currentStep: number;
  showConsent: boolean;
}) {
  const columns: Array<{ id: number; shortLabel: string }> = [
    ...INTAKE_STEPS.map((s) => ({ id: s.id, shortLabel: s.shortLabel })),
    ...(showConsent
      ? [{ id: INTAKE_STEPS.length + 1, shortLabel: "Consent" }]
      : []),
  ];
  return (
    <ol
      className="grid gap-2"
      style={{
        gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
      }}
      aria-label="Intake progress"
    >
      {columns.map((s) => {
        const done = s.id < currentStep;
        const active = s.id === currentStep;
        return (
          <li key={s.id} className="flex flex-col items-center gap-1.5">
            <div
              className={`h-1.5 w-full rounded-full ${
                done || active ? "bg-neutral-900" : "bg-neutral-200"
              }`}
              aria-hidden
            />
            <span
              className={`text-[11px] tracking-wide ${
                active ? "font-medium text-neutral-900" : "text-neutral-500"
              }`}
            >
              {s.shortLabel}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
