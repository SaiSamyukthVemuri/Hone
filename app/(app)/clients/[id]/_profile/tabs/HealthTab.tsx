import { ConsentSignaturesCard } from "@/components/consent-signatures-card";
import { PendingLink } from "@/components/pending-link";
import { ProfileKeyValue, ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { formatClinicalDate } from "@/lib/clinical-notes/clinical-date";
import type { PractitionerSignatureSummary } from "@/lib/consent/queries";
import { INTAKE_LINK_TTL_DAYS } from "@/lib/intake/queries";
import { computeIntakeLinkStatus } from "@/lib/intake/link-status";
import type { ConsentTemplateLite } from "@/lib/consent/signature-status";
import type { ClientIntakeForm, ClinicalNoteWithAuthor } from "@/lib/types/database";
import { IntakeResendCard } from "../../intake/IntakeResendCard";
import { StartAssistedIntakeButton } from "../../intake/StartAssistedIntakeButton";
import { ListRow, SplitWide, TabContent, TabTop, Tag, type TagTone } from "./tab-layout";

type KindSummary = { latest: ClinicalNoteWithAuthor | null; total: number };

export type HealthTabProps = {
  clientId: string;
  clientName: string;
  clientHasEmail: boolean;
  timeZone: string;
  intake: ClientIntakeForm | null;
  submittedIntake: Pick<ClientIntakeForm, "id" | "status" | "submitted_at" | "reviewed_at"> | null;
  cautions: string | null;
  fitzpatrickConfirmed: string;
  fitzpatrickSelfReported: string;
  clinicalNotes: { consultation: KindSummary; skin_hair_analysis: KindSummary } | null;
  consentTemplates: ConsentTemplateLite[];
  latestSignatures: PractitionerSignatureSummary[];
  consentUnavailable: boolean;
  canAskToSign?: boolean;
  nowMs: number;
};

const INTAKE_STATE: Record<"none" | ClientIntakeForm["status"], { title: string; tag: string; tone: TagTone }> = {
  none: { title: "No intake submitted", tag: "Not submitted", tone: "neutral" },
  in_progress: { title: "Intake in progress", tag: "In progress", tone: "neutral" },
  submitted: { title: "Intake on file", tag: "Awaiting review", tone: "warning" },
  reviewed: { title: "Intake on file", tag: "Reviewed", tone: "success" },
};

export function HealthTab({
  clientId,
  clientName,
  clientHasEmail,
  timeZone,
  intake,
  submittedIntake,
  cautions,
  fitzpatrickConfirmed,
  fitzpatrickSelfReported,
  clinicalNotes,
  consentTemplates,
  latestSignatures,
  consentUnavailable,
  canAskToSign = false,
  nowMs,
}: HealthTabProps) {
  const date = (iso: string | null | undefined) => (iso ? formatStudioDate(iso, timeZone) : "");
  const state = INTAKE_STATE[intake?.status ?? "none"] ?? INTAKE_STATE.none;
  const intakeHref = `/clients/${clientId}/intake`;
  const detail = !intake
    ? "No intake on file for this client. A link is sent automatically with each booking confirmation."
    : intake.status === "in_progress"
      ? `Intake started ${date(intake.started_at)}, not yet submitted.`
      : intake.status === "submitted"
        ? `Submitted ${date(intake.submitted_at)}`
        : `Reviewed ${date(intake.reviewed_at)}`;
  const consultation = clinicalNotes?.consultation.latest ?? null;
  const skin = clinicalNotes?.skin_hair_analysis.latest ?? null;

  return (
    <TabContent testId="profile-health-tab">
      <TabTop
        title="Health & Forms"
        description="Keep clinical cautions, intake and consent easy to find."
        action={
          intake ? (
            <PendingLink href={intakeHref} pendingLabel="Opening intake…" className={buttonClasses({ variant: "primary" })}>
              View intake
            </PendingLink>
          ) : undefined
        }
      />
      <SplitWide
        asideLabel="Clinical cautions, skin and consultation"
        main={
          <>
            <ProfilePanel title="Health intake" description="Current intake and review status" testId="health-intake-panel">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-fg">{state.title}</h3>
                  <p className="text-xs text-fg-muted">{detail}</p>
                </div>
                <Tag tone={state.tone}>{state.tag}</Tag>
              </div>
              {!intake && (
                <>
                  <div className="my-[14px] h-px bg-line" />
                  <div className="flex flex-wrap items-center gap-2">
                    <StartAssistedIntakeButton clientId={clientId} />
                  </div>
                </>
              )}
              {intake?.status === "in_progress" && (
                <div className="mt-3">
                  <IntakeResendCard
                    clientId={clientId}
                    intakeId={intake.id}
                    clientHasEmail={clientHasEmail}
                    linkMaybeExpired={nowMs - new Date(intake.started_at).getTime() > INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000}
                    status={computeIntakeLinkStatus(intake, nowMs)}
                    timeZone={timeZone}
                  />
                </div>
              )}
            </ProfilePanel>

            <ConsentSignaturesCard
              clientName={clientName}
              activeTemplates={consentTemplates}
              latestSignatures={latestSignatures}
              unavailable={consentUnavailable}
              timeZone={timeZone}
              askToSignClientId={canAskToSign ? clientId : null}
            />

            <ProfilePanel title="Intake history" description="Previous submissions and reviews" testId="health-intake-history">
              {submittedIntake ? (
                <ListRow>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-fg">{date(submittedIntake.reviewed_at ?? submittedIntake.submitted_at)}</h3>
                    <p className="mt-[3px] text-xs text-fg-muted">
                      Health intake · {submittedIntake.status === "reviewed" ? "reviewed" : "submitted, awaiting review"}
                    </p>
                  </div>
                  <PendingLink href={`${intakeHref}?intake=${encodeURIComponent(submittedIntake.id)}`} pendingLabel="Opening intake…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                    View
                  </PendingLink>
                </ListRow>
              ) : (
                <p className="text-xs text-fg-muted">No previous submissions.</p>
              )}
            </ProfilePanel>
          </>
        }
        aside={
          <>
            <ProfilePanel
              side
              title="Clinical cautions"
              testId="health-clinical-cautions"
              action={
                <PendingLink href={`/clients/${clientId}/edit`} pendingLabel="Opening the client editor…" className={PROFILE_TEXT_ACTION}>
                  Edit
                </PendingLink>
              }
            >
              {cautions ? (
                <div className="whitespace-pre-wrap rounded-[7px] border border-rose-200 bg-rose-50 p-[13px] text-[13px] text-rose-800 [overflow-wrap:anywhere] dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                  {cautions}
                </div>
              ) : (
                <p className="text-xs text-fg-muted">
                  No practitioner caution recorded. Absence of a note is not clinical clearance.
                </p>
              )}
            </ProfilePanel>

            <ProfilePanel side title="Skin & hair analysis" description="Practitioner assessment" testId="health-skin-hair">
              <dl className="grid gap-[11px]">
                <ProfileKeyValue label="Fitzpatrick · confirmed">{fitzpatrickConfirmed}</ProfileKeyValue>
                <ProfileKeyValue label="Self-reported intake">{fitzpatrickSelfReported}</ProfileKeyValue>
                <ProfileKeyValue label="Latest analysis">{skin ? formatClinicalDate(skin.occurred_at) : "Not recorded"}</ProfileKeyValue>
              </dl>
              {skin && <p className="mt-2.5 line-clamp-3 whitespace-pre-wrap text-xs text-fg [overflow-wrap:anywhere]">{skin.body}</p>}
              <PendingLink
                href={`/clients/${clientId}?tab=notes`}
                pendingLabel="Opening consultation…"
                className={buttonClasses({ variant: "secondary", size: "sm", className: "mt-[14px] w-fit" })}
              >
                Edit analysis
              </PendingLink>
            </ProfilePanel>

            <ProfilePanel
              side
              title="Consultation"
              testId="health-consultation"
              action={
                <PendingLink href={`/clients/${clientId}?tab=notes`} pendingLabel="Opening consultation…" className={PROFILE_TEXT_ACTION}>
                  View notes
                </PendingLink>
              }
            >
              {consultation ? (
                <>
                  <p className="line-clamp-4 whitespace-pre-wrap text-xs text-fg [overflow-wrap:anywhere]">{consultation.body}</p>
                  <p className="mt-[7px] text-[11px] text-fg-muted">{formatClinicalDate(consultation.occurred_at)}</p>
                </>
              ) : (
                <p className="text-xs text-fg-muted">No consultation on file.</p>
              )}
            </ProfilePanel>
          </>
        }
      />
    </TabContent>
  );
}
