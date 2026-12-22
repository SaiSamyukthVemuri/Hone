import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { buttonClasses } from "@/components/ui/button";
import { Explain } from "@/components/ui/explain";
import { Panel } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import {
  changeSummary,
  type AnswerChange,
  type ComparableIntake,
  type ComparedAnswer,
  type EarlierIntake,
  type IntakeComparison,
} from "@/lib/intake/compare-intakes";
import { MODALITY_WORDING } from "@/lib/intake/review-flags";

const TEXT_LINK = cx("inline-flex min-h-11 items-center rounded-sm font-medium text-fg underline underline-offset-2", FOCUS_RING);

export function IntakeChanges({
  clientId,
  status,
  earlier,
  comparison,
  reviewAvailable,
}: {
  clientId: string;
  status: "submitted" | "reviewed";
  earlier: EarlierIntake<ComparableIntake>;
  comparison: IntakeComparison;
  reviewAvailable: boolean;
}) {
  const compared = comparison.state === "compared" ? comparison : null;
  const { intake: before, reviewedFirst, unreviewedBetween } = earlier;
  return (
    <div id="intake-changes" data-testid="intake-changes" className="scroll-mt-20">
      <Panel
        title="What changed"
        className="gap-4 sm:p-5"
        aside={<StatusPill tone={status === "reviewed" ? "success" : "warning"}>{status === "reviewed" ? "Reviewed" : "Needs review"}</StatusPill>}
      >
        <div className="flex flex-col gap-0.5 text-sm">
          <p className="font-medium" data-testid="intake-changes-summary">{changeSummary(comparison, earlier)}</p>
          {status === "submitted" && !reviewAvailable ? <p>It cannot be marked reviewed in Hone.</p> : null}
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-fg-muted">
            <span>
              {reviewedFirst ? "Reviewed" : "Previous"} intake submitted <FormattedDateTime iso={before.submitted_at ?? ""} format="date" />
              {reviewedFirst && before.reviewed_at ? <>, reviewed <FormattedDateTime iso={before.reviewed_at} format="date" /></> : null}
              {compared && compared.same > 0 ? `. ${compared.same} ${compared.same === 1 ? "answer is" : "answers are"} the same` : ""}.
            </span>
            <PendingLink href={`/clients/${clientId}/intake?intake=${before.id}`} pendingLabel="Opening intake version…" className={TEXT_LINK}>
              {reviewedFirst ? "Open reviewed intake" : "Open previous intake"}
            </PendingLink>
            {unreviewedBetween.map((row) => (
              <PendingLink key={row.id} href={`/clients/${clientId}/intake?intake=${row.id}`} pendingLabel="Opening intake version…" className={TEXT_LINK}>
                <span>Open intake in between, <FormattedDateTime iso={row.submitted_at ?? ""} format="date" /></span>
              </PendingLink>
            ))}
          </div>
        </div>

        {compared?.sections.map((section) => (
          <section key={section.title} aria-label={section.title} className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold text-fg-muted">{section.title}</h3>
            <ul className="divide-y divide-line border-y border-line">
              {section.changes.map((change) => <ChangeRow key={change.key} change={change} />)}
            </ul>
          </section>
        ))}

        {compared && compared.reworded.length > 0 ? (
          <Explain summary={`Same answer, new question wording (${compared.reworded.length})`}>
            <ul className="flex flex-col gap-2">
              {compared.reworded.map((q) => (
                <li key={q.key} className="[overflow-wrap:anywhere]">Now: {q.now}<br />Before: {q.before}</li>
              ))}
            </ul>
          </Explain>
        ) : null}

        <p className="text-xs text-fg-muted">
          {compared?.wordingUnknown ? "The wording of an older questionnaire was not saved, so a question may have been worded differently. " : ""}
          Consent answers are not compared here. Each intake keeps its own consent record.
        </p>

        {status === "submitted" && reviewAvailable ? (
          <a href="#intake-review" className={buttonClasses({ className: "w-full sm:w-fit" })}>Go to Mark reviewed</a>
        ) : null}
      </Panel>
    </div>
  );
}

function ChangeRow({ change }: { change: AnswerChange }) {
  const badges = [...new Set(change.newFlags.flatMap((flag) => flag.badges))];
  return (
    <li className="flex flex-col gap-2 py-3 text-sm" data-testid={`intake-change-${change.key}`}>
      <h4 className="font-medium [overflow-wrap:anywhere]">{change.label}</h4>
      {change.previousLabel ? (
        <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">Before, this question was: {change.previousLabel}</p>
      ) : null}
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <Answer term="Before" answer={change.before} muted />
        <Answer term="Now" answer={change.now} />
      </dl>
      {change.added.length > 0 || change.removed.length > 0 ? (
        <p className="flex flex-col gap-0.5 text-xs [overflow-wrap:anywhere]">
          {change.added.length > 0 ? <span><span className="font-semibold">Added:</span> {change.added.join(", ")}</span> : null}
          {change.removed.length > 0 ? <span><span className="font-semibold">Removed:</span> {change.removed.join(", ")}</span> : null}
        </p>
      ) : null}
      {badges.length > 0 ? (
        <p className="flex flex-wrap gap-1.5">
          {badges.map((badge) => <StatusPill key={badge} tone="warning">{MODALITY_WORDING[badge]}</StatusPill>)}
        </p>
      ) : null}
    </li>
  );
}

function Answer({ term, answer, muted = false }: { term: string; answer: ComparedAnswer; muted?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">{term}</dt>
      <dd className={cx("whitespace-pre-wrap [overflow-wrap:anywhere]", muted || !answer.answered ? "text-fg-muted" : "text-fg")}>
        {answer.text}
        {answer.notes ? <span className="block">{answer.notes}</span> : null}
      </dd>
    </div>
  );
}
