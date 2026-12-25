import { questionnaireForRow, QUESTIONNAIRE_HISTORY_UNAVAILABLE } from "@/lib/intake/questionnaire";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { notFound } from "next/navigation";
import {
  requirePractitionerWithStudio,
  getPractitionersForStudio,
} from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import {
  getIntakeById,
  getIntakeHistoryForClient,
  INTAKE_LINK_TTL_DAYS,
} from "@/lib/intake/queries";
import {
  type Question, type Step,
} from "@/lib/intake/questions";
import { computeFitzpatrickEstimate } from "@/lib/intake/fitzpatrick";
import {
  ACKNOWLEDGEMENT_REVIEW_COPY,
  readElectrolysisAcknowledgement,
  type IntakeLifecycleStatus,
} from "@/lib/intake/acknowledgements";
import {
  INTAKE_CONSENT_REVIEW_COPY,
  PORTAL_PHOTO_CONSENT_COPY,
  intakeConsentResponseLabel,
  readIntakeConsentResponses,
} from "@/lib/intake/consent-forms";
import { buildConsentReviewModel } from "@/lib/intake/consent-review-model";
import { IntakeConsentRecordViewer } from "@/components/intake-consent-record-viewer";
import {
  getPortalPhotoConsentsForPractitionerView,
  type PortalPhotoConsentView,
} from "@/lib/consent/queries";
import { SignedConsentViewer } from "@/components/signed-consent-viewer";
import {
  ASSISTED_ENTRY_REVIEW_COPY,
  readAssistedEntry,
} from "@/lib/intake/entry-provenance";
import {
  REVIEW_ANSWER_COPY,
  reviewAnswerState,
  yesNoAnswerLabel,
} from "@/lib/intake/review-answers";
import {
  deriveIntakeReviewFlags,
  MODALITY_WORDING,
  type IntakeReviewFlag,
} from "@/lib/intake/review-flags";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { IntakeReviewForm } from "./IntakeReviewForm";
import { IntakeReissueCard } from "./IntakeReissueCard";
import { IntakeResendCard } from "./IntakeResendCard";
import { computeIntakeLinkStatus } from "@/lib/intake/link-status";
import { IntakeHistoryList } from "./IntakeHistoryList";
import { NoneAnswerSummary } from "./NoneAnswerSummary";
import { IntakeChanges } from "./IntakeChanges";
import { changeSummary, compareIntakes, earlierIntakeToCompare } from "@/lib/intake/compare-intakes";
import { dbErrorCode } from "@/lib/logging/error-class";

function optionLabel(q: Question, value: string): string {
  const match = q.options?.find((o) => o.value === value);
  return match?.label ?? value;
}

function renderResponse(q: Question, value: unknown, notes: unknown, noneValue: string): React.ReactNode {
  if (value === undefined || value === null || value === "") {
    return (
      <span className="text-neutral-400">
        {REVIEW_ANSWER_COPY.unanswered}
      </span>
    );
  }
  if (q.type === "multi_select") {
    if (!Array.isArray(value) || value.length === 0) {
      return <span className="text-neutral-400">None selected</span>;
    }
    const selected = (value as unknown[]).filter(
      (v): v is string => typeof v === "string",
    );
    if (selected.length === 1 && selected[0] === noneValue) {
      const noneLabel = optionLabel(q, noneValue);
      const others = (q.options ?? [])
        .filter((o) => o.value !== noneValue)
        .map((o) => o.label);
      return <NoneAnswerSummary noneLabel={noneLabel} options={others} />;
    }
    return (
      <span>{selected.map((v) => optionLabel(q, v)).join(", ")}</span>
    );
  }
  if (q.type === "single_select" && typeof value === "string") {
    return <span>{optionLabel(q, value)}</span>;
  }
  if (q.type === "yes_no") {
    const notesText =
      typeof notes === "string" && notes.trim().length > 0 ? notes : null;
    return (
      <span>
        <span className="font-medium">{yesNoAnswerLabel(value)}</span>
        {notesText && (
          <span className="block whitespace-pre-wrap text-neutral-600">
            {notesText}
          </span>
        )}
      </span>
    );
  }
  if (q.type === "checkbox") {
    return <span>{value === true ? "Confirmed" : "Not confirmed"}</span>;
  }
  if (typeof value === "string") {
    return <span className="whitespace-pre-wrap">{value}</span>;
  }
  return <span>{JSON.stringify(value)}</span>;
}

export default async function ClientIntakePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ intake?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const requestedIntakeId =
    typeof sp.intake === "string" && sp.intake ? sp.intake : null;
  const { studio } = await requirePractitionerWithStudio();

  const supabase = await createClient();
  const { data: client, error: clientErr } = await readWithPreferredName((includePreferred) =>
    supabase
    .from("clients")
    .select(`id, ${preferredNameColumn(includePreferred)}name, email`)
    .eq("studio_id", studio.id)
    .eq("id", id)
    .maybeSingle<{ id: string; name: string; preferred_name?: string | null; email: string | null }>(),
  );
  if (clientErr) throw new Error(`db_error:${dbErrorCode(clientErr)}`);
  if (!client) notFound();

  const [portalPhotos, history, practitioners] = await Promise.all([
    getPortalPhotoConsentsForPractitionerView(studio.id, id),
    getIntakeHistoryForClient(studio.id, id),
    getPractitionersForStudio(studio.id),
  ]);
  const latest = history[0] ?? null;

  let intake = latest;
  if (requestedIntakeId) {
    const match = history.find((h) => h.id === requestedIntakeId);
    if (match) {
      intake = match;
    } else {
      const looked = await getIntakeById(studio.id, requestedIntakeId);
      if (looked && looked.client_id === id) intake = looked;
    }
  }

  if (!intake) {
    return (
      <div className="flex flex-col gap-6">
        <PendingLink
          href={`/clients/${id}`}
          pendingLabel="Opening client…"
          className="min-w-0 [overflow-wrap:anywhere] text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          ← {clientDisplayName(client)}
        </PendingLink>
        <h1 className="text-3xl font-semibold tracking-tight">Health intake</h1>
        <p className="text-sm text-neutral-600">
          No intake on file for this client. An intake link is sent
          automatically with each booking confirmation, or you can request
          one below.
        </p>
        <IntakeReissueCard
          clientId={id}
          clientHasEmail={!!client.email}
        />
      </div>
    );
  }

  const reviewer = intake.reviewed_by
    ? practitioners.find((p) => p.id === intake.reviewed_by)
    : null;
  const catalogue = questionnaireForRow(intake.questionnaire_snapshot);
  const INTAKE_STEPS = catalogue.steps;
  const responses = (intake.responses ?? {}) as Record<string, unknown>;
  const viewingNonLatest = latest != null && intake.id !== latest.id;

  const reviewAvailable = catalogue.kind !== "invalid";
  const earlier = earlierIntakeToCompare(history, intake);
  const comparison = earlier ? compareIntakes(earlier.intake, intake) : null;
  const changesSummary = earlier && comparison ? changeSummary(comparison, earlier) : null;

  const historyRows = history.map((h) => ({
    id: h.id,
    status: h.status,
    started_at: h.started_at,
    submitted_at: h.submitted_at,
    reviewed_at: h.reviewed_at,
    reviewed_by_name: h.reviewed_by
      ? practitionerName(practitioners, h.reviewed_by)
      : null,
    requested_at: h.requested_at,
    requested_by_name: h.requested_by
      ? practitionerName(practitioners, h.requested_by)
      : null,
    isLatest: latest != null && h.id === latest.id,
  }));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <PendingLink
          href={`/clients/${id}`}
          pendingLabel="Opening client…"
          className="min-w-0 [overflow-wrap:anywhere] text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          ← {clientDisplayName(client)}
        </PendingLink>
        <h1 className="text-3xl font-semibold tracking-tight">Health intake</h1>
        <p className="text-sm text-neutral-500">
          {intake.status === "in_progress" && (
            <>
              Started <FormattedDateTime iso={intake.started_at} /> · not yet
              submitted
            </>
          )}
          {intake.status === "submitted" && intake.submitted_at && (
            <>
              Submitted <FormattedDateTime iso={intake.submitted_at} />
            </>
          )}
          {intake.status === "reviewed" && intake.reviewed_at && (
            <>
              Reviewed <FormattedDateTime iso={intake.reviewed_at} />
              {reviewer ? ` by ${reviewer.display_name || reviewer.email}` : ""}
            </>
          )}
        </p>
        {intake.status !== "in_progress" && (
          <p className="text-sm text-neutral-600" data-testid="intake-changes-line">
            {changesSummary ? (
              <a href="#intake-changes" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
                {changesSummary}
              </a>
            ) : "There is no earlier submitted intake to compare with."}
          </p>
        )}
        {viewingNonLatest && (
          <p className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
            You are viewing a previous intake.{" "}
            <Link
              href={`/clients/${id}/intake`}
              className="font-medium underline"
            >
              View current intake
            </Link>
          </p>
        )}
      </div>

      {intake.status === "in_progress" && (
        <section className="rounded-lg border border-neutral-300 p-5 dark:border-neutral-700">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
            With the client
          </h2>
          <p className="min-w-0 [overflow-wrap:anywhere] mt-2 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
            Sitting with {clientDisplayName(client)}? Work through the questionnaire together
            and record their answers. They complete their own confirmations and
            submit at the end.
          </p>
          <Link
            href={`/clients/${id}/intake/assist?intake=${intake.id}`}
            className="mt-4 inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
          >
            Complete intake with client
          </Link>
        </section>
      )}

      {intake.status === "in_progress" && (
        <IntakeResendCard
          clientId={id}
          intakeId={intake.id}
          clientHasEmail={!!client.email}
          linkMaybeExpired={
            Date.now() - new Date(intake.started_at).getTime() >
            INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000
          }
          status={computeIntakeLinkStatus(intake, Date.now())}
          timeZone={studio.timezone}
        />
      )}

      <IntakeReissueCard
        clientId={id}
        clientHasEmail={!!client.email}
      />

      <IntakeHistoryList
        clientId={id}
        rows={historyRows}
        clientHasEmail={!!client.email}
      />

      {responses.requires_epipen === "yes" && (
        <div className="rounded-md border border-red-400 bg-red-50 p-4 text-sm text-red-900 dark:border-red-700 dark:bg-red-950/40 dark:text-red-100">
          <p className="font-semibold uppercase tracking-wider text-xs">
            EpiPen required
          </p>
          <p className="mt-1">
            This client requires an EpiPen. Confirm they have it with them
            before starting treatment.
          </p>
        </div>
      )}

      {earlier && comparison && intake.status !== "in_progress" ? (
        <IntakeChanges
          clientId={id}
          status={intake.status}
          earlier={earlier}
          comparison={comparison}
          reviewAvailable={reviewAvailable}
        />
      ) : null}

      <AllergiesSummary responses={responses} />

      {catalogue.kind !== "invalid" ? <IntakeReviewFlags responses={responses} steps={INTAKE_STEPS} /> : null}

      {catalogue.kind !== "invalid" ? <FitzpatrickSummary responses={responses} steps={INTAKE_STEPS} /> : null}

      <IntakeEntrySummary
        responses={responses}
        reviewedBy={intake.reviewed_by}
      />

      <ElectrolysisAcknowledgementSummary
        responses={responses}
        status={intake.status}
      />

      <IntakeConsentFormsSummary
        responses={responses}
        status={intake.status}
        portalPhotos={portalPhotos}
      />

      {intake.status === "in_progress" ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
          The client has not submitted their intake yet. Responses shown below
          are what they have entered so far.
        </p>
      ) : null}

      {catalogue.kind === "legacy" ? <p className="rounded-md border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400">
        Question and answer labels below use the current questionnaire.
        The original questionnaire wording was not saved with this intake
        and may have been different. Stored answers are unchanged.
      </p> : catalogue.kind === "known" ? <p className="text-sm text-neutral-600">
        Labels below use the questionnaire saved when this intake was issued.
        This does not confirm that every question was read.
      </p> : <p role="alert">{QUESTIONNAIRE_HISTORY_UNAVAILABLE}</p>}

      <div className="flex flex-col gap-4">
        {INTAKE_STEPS.map((s) => (
          <details
            key={s.id}
            open
            className="group rounded-lg border border-neutral-200 dark:border-neutral-800"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
                  Step {s.id} of {INTAKE_STEPS.length}
                </span>
                <h2 className="text-base font-medium tracking-tight text-neutral-900 dark:text-neutral-100">
                  {s.title}
                </h2>
              </div>
              <span
                aria-hidden
                className="select-none text-neutral-500 transition-transform group-open:rotate-180"
              >
                ▾
              </span>
            </summary>
            <div className="border-t border-neutral-200 px-5 py-5 dark:border-neutral-800">
              <dl className="grid grid-cols-1 gap-x-8 gap-y-5 text-sm md:grid-cols-2">
                {s.questions.map((q) => {
                  const state = reviewAnswerState(q, responses, intake.status, INTAKE_STEPS);
                  return (
                    <div key={q.key} className="flex flex-col gap-1">
                      <dt className="text-xs font-medium text-neutral-500">
                        {q.label}
                      </dt>
                      <dd className="text-neutral-900 dark:text-neutral-100">
                        {state === "answered" ? (
                          renderResponse(
                            q,
                            responses[q.key],
                            responses[`${q.key}_notes`],
                            catalogue.noneValue,
                          )
                        ) : (
                          <span className="text-neutral-400">
                            {REVIEW_ANSWER_COPY[state]}
                          </span>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          </details>
        ))}
      </div>

      <IntakeReviewForm
        intakeId={intake.id}
        clientId={id}
        initialNotes={intake.practitioner_notes}
        status={intake.status}
        reviewAvailable={reviewAvailable}
        reviewedAtIso={intake.reviewed_at}
        changesSummary={reviewAvailable && intake.status === "submitted" ? changesSummary : null}
        reviewedByName={
          reviewer ? reviewer.display_name || reviewer.email : null
        }
      />
    </div>
  );
}

function practitionerName(
  practitioners: ReadonlyArray<{
    id: string;
    display_name: string | null;
    email: string;
  }>,
  id: string,
): string | null {
  const match = practitioners.find((p) => p.id === id);
  if (!match) return null;
  return match.display_name?.trim() ? match.display_name : match.email;
}

function flagTone(level: IntakeReviewFlag["level"]): string {
  if (level === "authorization") {
    return "border-red-400 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950/40 dark:text-red-100";
  }
  if (level === "review") {
    return "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-700 dark:bg-rose-950/30 dark:text-rose-100";
  }
  return "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100";
}

function IntakeReviewFlags({
  responses, steps,
}: {
  responses: Record<string, unknown>;
  steps: ReadonlyArray<Step>;
}) {
  const flags = deriveIntakeReviewFlags(responses, steps);
  if (flags.length === 0) return null;

  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
        Intake review needed
      </h2>
      <p className="mt-1 text-xs text-neutral-500">
        Based on the latest recorded intake. Hone surfaces intake answers for
        review only and does not make treatment decisions. Review guidance uses
        current rules; evidence labels use the saved questionnaire when available.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {flags.map((flag) => (
          <li
            key={flag.id}
            className={`rounded-md border p-3 text-sm ${flagTone(flag.level)}`}
          >
            <span className="font-medium">{flag.category}</span>
            <p className="mt-1 text-xs opacity-80">{flag.basis}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {flag.badges.map((badge) => (
                <span
                  key={badge}
                  className="rounded-full border border-current/30 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
                >
                  {MODALITY_WORDING[badge]}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-neutral-500">
        Use professional judgment and clinic policy.
      </p>
    </section>
  );
}

function AllergiesSummary({
  responses,
}: {
  responses: Record<string, unknown>;
}) {
  const hasAllergies = responses.has_allergies === "yes";
  const allergyNotes =
    typeof responses.has_allergies_notes === "string"
      ? responses.has_allergies_notes.trim()
      : "";
  const metalAllergy = responses.metal_allergy === "yes";
  const metalTypes = Array.isArray(responses.metal_allergy_types)
    ? (responses.metal_allergy_types as unknown[]).filter(
        (v): v is string => typeof v === "string",
      )
    : [];
  const metalOther =
    typeof responses.metal_allergy_other_text === "string"
      ? responses.metal_allergy_other_text.trim()
      : "";
  const latexAllergy = responses.latex_allergy === "yes";
  const anestheticAllergy = responses.anesthetic_allergy === "yes";

  if (
    !hasAllergies &&
    !metalAllergy &&
    !latexAllergy &&
    !anestheticAllergy
  ) {
    return null;
  }

  const metalDetail: string[] = [];
  if (metalTypes.length > 0) metalDetail.push(metalTypes.join(", "));
  if (metalOther) metalDetail.push(metalOther);

  return (
    <section className="rounded-lg border border-rose-300 bg-rose-50 p-5 dark:border-rose-700 dark:bg-rose-950/30">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-rose-800 dark:text-rose-300">
        Allergies summary
      </h2>
      <ul className="mt-3 flex flex-col gap-1.5 text-sm text-rose-900 dark:text-rose-100">
        <li>
          <span className="font-medium">Severe reaction / EpiPen:</span>{" "}
          {yesNoAnswerLabel(responses.requires_epipen)}
        </li>
        {hasAllergies && (
          <li>
            <span className="font-medium">Allergies:</span>{" "}
            {allergyNotes || "Yes (no details provided)"}
          </li>
        )}
        {metalAllergy && (
          <li>
            <span className="font-medium">Metal allergy:</span>{" "}
            {metalDetail.length > 0 ? metalDetail.join("; ") : "Yes"}
          </li>
        )}
        {latexAllergy && (
          <li>
            <span className="font-medium">Latex allergy:</span> Yes
          </li>
        )}
        {anestheticAllergy && (
          <li>
            <span className="font-medium">Topical anesthetic allergy:</span> Yes
          </li>
        )}
      </ul>
    </section>
  );
}

function FitzpatrickSummary({
  responses, steps,
}: {
  responses: Record<string, unknown>;
  steps: ReadonlyArray<Step>;
}) {
  const estimate = computeFitzpatrickEstimate(responses);
  const hairColorRaw = responses.hair_color_in_treatment_area;
  const hairTextureRaw = responses.hair_texture_in_treatment_area;
  const hairColorLabel =
    typeof hairColorRaw === "string"
      ? resolveOptionLabel("hair_color_in_treatment_area", hairColorRaw, steps)
      : null;
  const hairTextureLabel =
    typeof hairTextureRaw === "string"
      ? resolveOptionLabel("hair_texture_in_treatment_area", hairTextureRaw, steps)
      : null;

  if (!estimate && !hairColorLabel && !hairTextureLabel) {
    return null;
  }

  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
        Fitzpatrick skin typing
      </h2>
      <ul className="mt-3 flex flex-col gap-1.5 text-sm text-neutral-800 dark:text-neutral-200">
        {estimate ? (
          <>
            <li>
              <span className="font-medium">Estimated Fitzpatrick type:</span>{" "}
              {estimate.type}
            </li>
            <li>
              <span className="font-medium">Score:</span> {estimate.score} / 40
            </li>
          </>
        ) : (
          <li className="text-neutral-500">Fitzpatrick: not completed.</li>
        )}
        {(hairColorLabel || hairTextureLabel) && (
          <li>
            <span className="font-medium">Hair in treatment area:</span>{" "}
            {[hairColorLabel, hairTextureLabel].filter(Boolean).join(", ")}
          </li>
        )}
      </ul>
      <p className="mt-3 text-xs text-neutral-500">
        Self-reported intake estimate, not a clinical assessment.
      </p>
    </section>
  );
}

function ElectrolysisAcknowledgementSummary({
  responses,
  status,
}: {
  responses: Record<string, unknown>;
  status: IntakeLifecycleStatus;
}) {
  const view = readElectrolysisAcknowledgement(responses, status);

  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
        {ACKNOWLEDGEMENT_REVIEW_COPY.heading}
      </h2>
      <div className="mt-3 flex flex-col gap-2 text-sm text-neutral-800 dark:text-neutral-200">
        {view.state === "acknowledged" && (
          <>
            <p className="font-medium">
              {ACKNOWLEDGEMENT_REVIEW_COPY.acknowledged}
            </p>
            <p className="whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
              {view.wording}
            </p>
            <p className="text-xs text-neutral-500">
              Version {view.version}
              {view.acceptedAtIso && (
                <>
                  {" · "}
                  <FormattedDateTime iso={view.acceptedAtIso} />
                </>
              )}
            </p>
          </>
        )}
        {view.state === "not_acknowledged" && (
          <>
            <p className="font-medium">
              {ACKNOWLEDGEMENT_REVIEW_COPY.notAcknowledged}
            </p>
            <p className="whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
              {view.wording}
            </p>
            <p className="text-xs text-neutral-500">Version {view.version}</p>
          </>
        )}
        {view.state === "no_record" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {ACKNOWLEDGEMENT_REVIEW_COPY.noRecord}
          </p>
        )}
        {view.state === "not_recorded" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {ACKNOWLEDGEMENT_REVIEW_COPY.notRecorded}
          </p>
        )}
        {view.state === "unreadable" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {ACKNOWLEDGEMENT_REVIEW_COPY.unreadable}
          </p>
        )}
      </div>
      <p className="mt-3 text-xs text-neutral-500">
        {ACKNOWLEDGEMENT_REVIEW_COPY.caveat}
      </p>
    </section>
  );
}

function IntakeEntrySummary({
  responses,
  reviewedBy,
}: {
  responses: Record<string, unknown>;
  reviewedBy: string | null;
}) {
  const view = readAssistedEntry(responses);
  if (view.state === "none") return null;

  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
        {ASSISTED_ENTRY_REVIEW_COPY.heading}
      </h2>
      <div className="mt-3 flex flex-col gap-2 text-sm text-neutral-800 dark:text-neutral-200">
        {view.state === "unreadable" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {ASSISTED_ENTRY_REVIEW_COPY.unreadable}
          </p>
        )}
        {view.state === "assisted" && (
          <>
            <p className="font-medium">
              {ASSISTED_ENTRY_REVIEW_COPY.assistedLead}{" "}
              {view.startedBy.display_name} on{" "}
              <FormattedDateTime iso={view.startedAtIso} />.
            </p>
            {view.showLastUpdated && (
              <p className="text-neutral-700 dark:text-neutral-300">
                Answers were last recorded by {view.lastUpdatedBy.display_name}{" "}
                on <FormattedDateTime iso={view.lastUpdatedAtIso} />.
              </p>
            )}
            <p className="text-neutral-700 dark:text-neutral-300">
              {view.handoffAtIso && view.handoffBy ? (
                <>
                  {ASSISTED_ENTRY_REVIEW_COPY.handedOver}{" "}
                  {view.handoffBy.display_name} on{" "}
                  <FormattedDateTime iso={view.handoffAtIso} />.{" "}
                  {ASSISTED_ENTRY_REVIEW_COPY.handedOverTail}
                </>
              ) : (
                ASSISTED_ENTRY_REVIEW_COPY.notHandedOver
              )}
            </p>
            <p className="text-xs text-neutral-500">
              {ASSISTED_ENTRY_REVIEW_COPY.acknowledgementSeparate}
            </p>
            {reviewedBy &&
              (reviewedBy === view.startedBy.practitioner_id ||
                reviewedBy === view.lastUpdatedBy.practitioner_id) && (
                <p className="text-xs text-neutral-500">
                  {ASSISTED_ENTRY_REVIEW_COPY.selfReviewed}
                </p>
              )}
          </>
        )}
      </div>
    </section>
  );
}

function resolveOptionLabel(key: string, value: string, steps: ReadonlyArray<Step>): string {
  for (const step of steps) {
    const q = step.questions.find((qq) => qq.key === key);
    if (q && q.options) {
      const opt = q.options.find((o) => o.value === value);
      return opt?.label ?? value;
    }
  }
  return value;
}

function portalPhotoLabel(state: PortalPhotoConsentView["state"]): string {
  switch (state) {
    case "granted":
      return PORTAL_PHOTO_CONSENT_COPY.granted;
    case "denied":
      return PORTAL_PHOTO_CONSENT_COPY.denied;
    case "outdated":
      return PORTAL_PHOTO_CONSENT_COPY.needsReview;
    default:
      return PORTAL_PHOTO_CONSENT_COPY.notCompleted;
  }
}

function IntakeConsentFormsSummary({
  responses,
  status,
  portalPhotos,
}: {
  responses: Record<string, unknown>;
  status: IntakeLifecycleStatus;
  portalPhotos: PortalPhotoConsentView[];
}) {
  const view = readIntakeConsentResponses(responses, status);
  const model = buildConsentReviewModel({
    intakeForms: view.state === "recorded" ? view.forms : [],
    portalPhotos,
  });
  const hasCurrent =
    model.currentIntakeForms.length > 0 || model.currentPortalPhotos.length > 0;

  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
        {INTAKE_CONSENT_REVIEW_COPY.heading}
      </h2>

      {hasCurrent && (
        <div className="mt-3" data-testid="consent-current-block">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
            {INTAKE_CONSENT_REVIEW_COPY.currentHeading}
          </h3>
          <div className="mt-2 flex flex-col gap-4 text-sm text-neutral-800 dark:text-neutral-200">
            {model.currentIntakeForms.map((form, i) => (
              <div
                key={`${form.formType}-${i}`}
                className="flex flex-col gap-1"
                data-testid="intake-review-consent-form"
                data-form-type={form.formType}
              >
                <p className="font-medium">{form.titleSnapshot}</p>
                <p
                  data-testid="consent-current-status"
                  className="font-medium text-neutral-700 dark:text-neutral-300"
                >
                  {intakeConsentResponseLabel(form)}
                </p>
                <p className="text-xs text-neutral-500">
                  {INTAKE_CONSENT_REVIEW_COPY.recordedInIntake}
                  {" · "}Version {form.templateVersion}
                  {form.respondedAtIso && (
                    <>
                      {" · "}
                      <FormattedDateTime iso={form.respondedAtIso} />
                    </>
                  )}
                </p>
                <IntakeConsentRecordViewer
                  form={form}
                  label={INTAKE_CONSENT_REVIEW_COPY.viewRecordedForm}
                />
              </div>
            ))}

            {model.currentPortalPhotos.map((photo) => (
              <div
                key={photo.templateId}
                data-testid="review-portal-photo-consent"
                data-template-id={photo.templateId}
                data-state={photo.state}
                className="flex flex-col gap-1 text-sm"
              >
                <p className="font-medium">{photo.templateTitle}</p>
                <p
                  data-testid="review-portal-photo-status"
                  className="font-medium text-neutral-700 dark:text-neutral-300"
                >
                  {portalPhotoLabel(photo.state)}
                </p>
                {photo.record?.signed_at ? (
                  <p className="text-xs text-neutral-500">
                    {PORTAL_PHOTO_CONSENT_COPY.currentPortalResponse}
                    {" · "}
                    <FormattedDateTime iso={photo.record.signed_at} />
                    {" · "}Version {photo.record.template_version}
                  </p>
                ) : (
                  <p className="text-xs text-neutral-500">
                    {PORTAL_PHOTO_CONSENT_COPY.notCompletedHint}
                  </p>
                )}
                {photo.state === "outdated" && (
                  <p className="text-xs text-neutral-500">
                    {PORTAL_PHOTO_CONSENT_COPY.needsReviewHint}
                  </p>
                )}
                {photo.record && (
                  <SignedConsentViewer
                    record={photo.record}
                    formType="photo_consent"
                    currentVersion={photo.currentVersion}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-col gap-4 text-sm text-neutral-800 dark:text-neutral-200">
        {view.state === "no_record" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {INTAKE_CONSENT_REVIEW_COPY.noRecord}
          </p>
        )}
        {view.state === "none_recorded" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {INTAKE_CONSENT_REVIEW_COPY.noneRecorded}
          </p>
        )}
        {view.state === "unreadable" && (
          <p className="text-neutral-600 dark:text-neutral-400">
            {INTAKE_CONSENT_REVIEW_COPY.unreadable}
          </p>
        )}
      </div>

      {model.history.length > 0 && (
        <details
          className="mt-5 border-t border-neutral-200 pt-4 dark:border-neutral-800"
          data-testid="consent-history-block"
        >
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wider text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300">
            {INTAKE_CONSENT_REVIEW_COPY.historyToggle}
          </summary>
          <div className="mt-3 flex flex-col gap-4 text-sm">
            {model.history.map((entry, i) => (
              <div
                key={`${entry.form.formType}-${i}`}
                className="flex flex-col gap-1"
                data-testid="consent-history-entry"
                data-form-type={entry.form.formType}
                data-provenance={entry.provenance}
              >
                <p className="font-medium">{entry.form.titleSnapshot}</p>
                <p className="text-xs uppercase tracking-wider text-neutral-500">
                  {INTAKE_CONSENT_REVIEW_COPY.previousResponse}
                </p>
                <p
                  data-testid="consent-history-status"
                  className="font-medium text-neutral-700 dark:text-neutral-300"
                >
                  {intakeConsentResponseLabel(entry.form)}
                </p>
                <p className="text-xs text-neutral-500">
                  {INTAKE_CONSENT_REVIEW_COPY.recordedInIntake}
                  {" · "}Version {entry.form.templateVersion}
                  {entry.form.respondedAtIso && (
                    <>
                      {" · "}
                      <FormattedDateTime iso={entry.form.respondedAtIso} />
                    </>
                  )}
                </p>
                <p
                  data-testid="consent-history-provenance"
                  className="text-xs text-neutral-500"
                >
                  {entry.provenance === "superseded_by_portal"
                    ? INTAKE_CONSENT_REVIEW_COPY.supersededByPortal
                    : entry.provenance === "also_answered_in_portal"
                      ? INTAKE_CONSENT_REVIEW_COPY.alsoAnsweredInPortal
                      : INTAKE_CONSENT_REVIEW_COPY.noLongerCollected}
                </p>
                <IntakeConsentRecordViewer
                  form={entry.form}
                  label={INTAKE_CONSENT_REVIEW_COPY.viewPreviousForm}
                />
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-neutral-500">
            {INTAKE_CONSENT_REVIEW_COPY.historicalNote}
          </p>
        </details>
      )}

      <p className="mt-3 text-xs text-neutral-500">
        {INTAKE_CONSENT_REVIEW_COPY.caveat}
      </p>
    </section>
  );
}
