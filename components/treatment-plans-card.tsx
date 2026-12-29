"use client";

import { displayArea } from "@/lib/sessions/display-area";
import { memo, useCallback, useState, useTransition } from "react";
import { useSubmissionId } from "@/components/use-submission-id";

import { Button, buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { useRouter } from "next/navigation";
import type { TreatmentPlanWithStages } from "@/lib/treatment-plans/queries";
import { formatStudioDateTime } from "@/lib/clients/last-visit";
import {
  TreatmentScheduleEditor,
  type TreatmentScheduleAction,
} from "@/components/treatment-schedule-editor";
import { computePlannedVsActual } from "@/lib/treatment-time/plans";
import { formatMinutes } from "@/lib/treatment-time/format";
import { MultiAreaPicker } from "@/components/multi-area-picker";
import {
  formatTimelineMonths,
  resolveTreatmentAreas,
} from "@/lib/treatment-plans/display";

const PRIMARY_AREA_MAX = 60;
const MAX_NAME = 100;

function buildAutoPlanName(areas: string[]): string {
  if (areas.length === 0) return "";
  if (areas.length === 1) return `${areas[0]} treatment plan`;
  const allJoined = `${areas.join(" + ")} treatment plan`;
  if (allJoined.length <= MAX_NAME) return allJoined;
  const tailCount = areas.length - 2;
  return `${areas[0]} + ${areas[1]} + ${tailCount} more treatment plan`;
}

type ActionFn = (formData: FormData) => Promise<
  { ok: true } | { ok: false; error: string }
>;

type Props = {
  clientId: string;
  plans: TreatmentPlanWithStages[];
  createAction: ActionFn;
  closeAction: ActionFn;
  updateNotesAction: ActionFn;
  createStageAction: TreatmentScheduleAction;
  updateStageAction: TreatmentScheduleAction;
  deleteStageAction: TreatmentScheduleAction;
  practitionerNames: Record<string, string>;
  timeZone: string;
  autoOpenCreate?: boolean;
  returnTo?: string | null;
};

export function TreatmentPlansCard({
  clientId,
  plans,
  createAction,
  closeAction,
  updateNotesAction,
  createStageAction,
  updateStageAction,
  deleteStageAction,
  practitionerNames,
  timeZone,
  autoOpenCreate = false,
  returnTo = null,
}: Props) {
  const [adding, setAdding] = useState(autoOpenCreate);
  const router = useRouter();
  const clearCreateUrlParams = () => {
    router.replace(`/clients/${clientId}?tab=notes`, { scroll: false });
  };
  const beginSubmission = useSubmissionId();
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [areas, setAreas] = useState<string[]>([]);
  const [timelineMin, setTimelineMin] = useState("");
  const [timelineMax, setTimelineMax] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleAreasChange(next: string[]) {
    setAreas(next);
    if (!nameTouched) {
      setName(buildAutoPlanName(next));
    }
  }

  const active = plans.filter((p) => p.status === "active");
  const closed = plans.filter((p) => p.status === "closed");

  function submitCreate() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Plan name is required.");
      return;
    }
    if (trimmedName.length > MAX_NAME) {
      setError(`Plan name must be ${MAX_NAME} characters or fewer.`);
      return;
    }
    for (const a of areas) {
      if (a.length > PRIMARY_AREA_MAX) {
        setError(
          `Each treatment area must be ${PRIMARY_AREA_MAX} characters or fewer.`,
        );
        return;
      }
    }
    const trimMin = timelineMin.trim();
    const trimMax = timelineMax.trim();
    if (trimMin && trimMax) {
      const a = parseInt(trimMin, 10);
      const b = parseInt(trimMax, 10);
      if (Number.isFinite(a) && Number.isFinite(b) && a > b) {
        setError("Timeline from-months must be less than or equal to to-months.");
        return;
      }
    }

    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("name", trimmedName);
    for (const a of areas) {
      fd.append("treatment_areas", a);
    }
    if (areas.length === 0) {
      fd.append("treatment_areas", "");
    }
    if (trimMin) fd.set("estimated_timeline_months_min", trimMin);
    if (trimMax) fd.set("estimated_timeline_months_max", trimMax);

    setError(null);
    startTransition(async () => {
      const completeSubmission = beginSubmission(fd);
      const res = await createAction(fd);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      completeSubmission();
      setName("");
      setNameTouched(false);
      setAreas([]);
      setTimelineMin("");
      setTimelineMax("");
      setAdding(false);
      clearCreateUrlParams();
    });
  }

  const submitClose = useCallback((planId: string) => {
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("plan_id", planId);
    setError(null);
    startTransition(async () => {
      const res = await closeAction(fd);
      if (!res.ok) setError(res.error);
    });
  }, [clientId, closeAction]);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 md:px-5 md:py-[18px]">
      <header className="flex flex-col gap-0.5">
        <h2 className="text-lg font-semibold tracking-tight text-fg">
          Treatment plans
        </h2>
        <p className="text-xs text-neutral-500">Goals and agreed treatment plan</p>
      </header>

      {plans.length === 0 && !adding && (
        <p className="text-[13px] text-fg-muted">No treatment plans recorded.</p>
      )}

      {active.length > 0 && (
        <div className="flex flex-col gap-3">
          {active.map((p) => (
            <PlanCard
              key={p.id}
              plan={p}
              clientId={clientId}
              practitionerNames={practitionerNames}
              timeZone={timeZone}
              pending={pending}
              onClose={submitClose}
              updateNotesAction={updateNotesAction}
              createStageAction={createStageAction}
              updateStageAction={updateStageAction}
              deleteStageAction={deleteStageAction}
            />
          ))}
        </div>
      )}

      {closed.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-xs font-medium uppercase tracking-wider text-neutral-400">
            Closed
          </p>
          <div className="flex flex-col gap-3">
            {closed.map((p) => (
              <PlanCard
                key={p.id}
                plan={p}
                clientId={clientId}
                practitionerNames={practitionerNames}
                timeZone={timeZone}
                pending={pending}
                onClose={null}
                updateNotesAction={updateNotesAction}
                createStageAction={createStageAction}
                updateStageAction={updateStageAction}
                deleteStageAction={deleteStageAction}
              />
            ))}
          </div>
        </div>
      )}

      {error && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      {adding ? (
        <div className="flex flex-col gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900">
          <p className="text-sm font-medium">Create treatment plan</p>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
              Treatment areas
            </span>
            <MultiAreaPicker
              selected={areas}
              onChange={handleAreasChange}
              idPrefix="plan-create"
            />
            <span className="text-[11px] text-neutral-500">
              Pick the areas this plan covers (e.g. Chin and Jawline).
              You can leave this blank.
            </span>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wider text-neutral-500">
              Plan name
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              maxLength={MAX_NAME}
              placeholder="e.g. Chin treatment plan"
              autoFocus={autoOpenCreate}
              className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <span className="text-[11px] text-neutral-500">
              Auto-filled from the areas. Edit it if you like.
            </span>
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] uppercase tracking-wider text-neutral-500">
              Estimated treatment timeline
            </span>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                value={timelineMin}
                onChange={(e) => setTimelineMin(e.target.value)}
                placeholder="18"
                aria-label="Timeline minimum months"
                className="w-20 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
              />
              <span className="text-sm text-neutral-600">to</span>
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                value={timelineMax}
                onChange={(e) => setTimelineMax(e.target.value)}
                placeholder="24"
                aria-label="Timeline maximum months"
                className="w-20 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
              />
              <span className="text-sm text-neutral-600">months</span>
            </div>
            <span className="text-[11px] text-neutral-500">
              Most electrolysis plans are discussed over months, not a
              fixed number of visits. Many clients need 18 to 24 months
              depending on area, density, hormones, consistency, session
              length, and skin tolerance. Both fields are optional.
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={submitCreate}
              disabled={pending}
              className="rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              Create plan
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setName("");
                setNameTouched(false);
                setAreas([]);
                setTimelineMin("");
                setTimelineMax("");
                setError(null);
                clearCreateUrlParams();
              }}
              disabled={pending}
              className="rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-700 dark:border-neutral-700"
            >
              Cancel
            </button>
            {returnTo && (
              <a
                href={returnTo}
                className="self-center rounded-md px-2 py-2 text-sm text-neutral-500 hover:underline"
              >
                Back to appointment
              </a>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cx(buttonClasses({ variant: "secondary", size: "sm" }), "self-start")}
        >
          Create plan
        </button>
      )}
    </section>
  );
}

const PlanCard = memo(function PlanCard({
  plan,
  clientId,
  practitionerNames,
  timeZone,
  pending,
  onClose,
  updateNotesAction,
  createStageAction,
  updateStageAction,
  deleteStageAction,
}: {
  plan: TreatmentPlanWithStages;
  clientId: string;
  practitionerNames: Record<string, string>;
  timeZone: string;
  pending: boolean;
  onClose: ((planId: string) => void) | null;
  updateNotesAction: ActionFn;
  createStageAction: TreatmentScheduleAction;
  updateStageAction: TreatmentScheduleAction;
  deleteStageAction: TreatmentScheduleAction;
}) {
  const isClosed = plan.status === "closed";
  const createdBy = plan.created_by_practitioner_id
    ? practitionerNames[plan.created_by_practitioner_id]
    : null;
  const closedBy = plan.closed_by_practitioner_id
    ? practitionerNames[plan.closed_by_practitioner_id]
    : null;

  const [editing, setEditing] = useState(false);

  const areaChips = resolveTreatmentAreas(plan);
  const timelineLabel = formatTimelineMonths(
    plan.estimated_timeline_months_min,
    plan.estimated_timeline_months_max,
  );

  return (
    <div
      className={`flex flex-col gap-3 rounded-md border p-4 ${
        isClosed
          ? "border-neutral-200 bg-neutral-50 opacity-75 dark:border-neutral-800 dark:bg-neutral-900"
          : "border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            {plan.name}
          </p>
          {areaChips.map((area) => (
            <span
              key={area}
              className="rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
              title="Treatment area"
            >
              {displayArea(area)}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {!isClosed && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="rounded-md border border-neutral-300 px-2.5 py-1 text-[11px] font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
            >
              Edit plan
            </button>
          )}
          {isClosed ? (
            <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
              Closed
            </span>
          ) : (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              Active
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-0.5 text-xs text-neutral-500">
        <span>
          Created <time dateTime={plan.created_at}>{formatStudioDateTime(plan.created_at, timeZone)}</time>
          {createdBy ? ` by ${createdBy}` : ""}
        </span>
        {isClosed && plan.closed_at && (
          <span>
            Closed <time dateTime={plan.closed_at}>{formatStudioDateTime(plan.closed_at, timeZone)}</time>
            {closedBy ? ` by ${closedBy}` : ""}
          </span>
        )}
      </div>

      {timelineLabel && (
        <div className="flex flex-col gap-0.5 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs dark:border-neutral-800 dark:bg-neutral-900">
          <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            Estimated treatment timeline
          </p>
          <p className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
            {timelineLabel}
          </p>
          <p className="text-[11px] text-neutral-500">
            An estimate, not a guarantee. Can change as treatment progresses.
          </p>
        </div>
      )}

      <PlannedVsActualBlock plan={plan} />

      <TreatmentScheduleEditor
        planId={plan.id}
        clientId={clientId}
        isClosed={isClosed}
        stages={plan.stages}
        createStageAction={createStageAction}
        updateStageAction={updateStageAction}
        deleteStageAction={deleteStageAction}
      />

      <PlanNotesEditor
        plan={plan}
        clientId={clientId}
        isClosed={isClosed}
        action={updateNotesAction}
        editing={editing}
        setEditing={setEditing}
      />

      <p className="border-t border-dashed border-neutral-200 pt-2 text-[11px] text-neutral-500 dark:border-neutral-800">
        Legacy visit estimate: {plan.attached_count} of{" "}
        {plan.suggested_visit_count}.
      </p>

      {onClose && !isClosed && (
        <div className="flex flex-col gap-2 pt-1">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onClose(plan.id)}
            disabled={pending}
            className="self-start"
          >
            Close plan
          </Button>
        </div>
      )}
    </div>
  );
});

function PlanNotesEditor({
  plan,
  clientId,
  isClosed,
  action,
  editing,
  setEditing,
}: {
  plan: TreatmentPlanWithStages;
  clientId: string;
  isClosed: boolean;
  action: ActionFn;
  editing: boolean;
  setEditing: (next: boolean) => void;
}) {
  const [practitioner, setPractitioner] = useState(
    plan.practitioner_notes ?? "",
  );
  const [areasDraft, setAreasDraft] = useState<string[]>(
    plan.treatment_areas && plan.treatment_areas.length > 0
      ? [...plan.treatment_areas]
      : plan.primary_area
        ? [plan.primary_area]
        : [],
  );
  const [timelineMinDraft, setTimelineMinDraft] = useState(
    plan.estimated_timeline_months_min != null
      ? String(plan.estimated_timeline_months_min)
      : "",
  );
  const [timelineMaxDraft, setTimelineMaxDraft] = useState(
    plan.estimated_timeline_months_max != null
      ? String(plan.estimated_timeline_months_max)
      : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const hasNotes =
    (plan.budget_notes && plan.budget_notes.length > 0) ||
    (plan.practitioner_notes && plan.practitioner_notes.length > 0);

  if (isClosed && !hasNotes) return null;

  function submit() {
    setError(null);
    for (const a of areasDraft) {
      if (a.length > PRIMARY_AREA_MAX) {
        setError(
          `Each treatment area must be ${PRIMARY_AREA_MAX} characters or fewer.`,
        );
        return;
      }
    }
    const tmin = timelineMinDraft.trim();
    const tmax = timelineMaxDraft.trim();
    if (tmin && tmax) {
      const a = parseInt(tmin, 10);
      const b = parseInt(tmax, 10);
      if (Number.isFinite(a) && Number.isFinite(b) && a > b) {
        setError("Timeline from-months must be less than or equal to to-months.");
        return;
      }
    }
    const fd = new FormData();
    fd.set("plan_id", plan.id);
    fd.set("client_id", clientId);
    fd.set("practitioner_notes", practitioner);
    if (areasDraft.length === 0) {
      fd.append("treatment_areas", "");
    } else {
      for (const a of areasDraft) {
        fd.append("treatment_areas", a);
      }
    }
    fd.set("estimated_timeline_months_min", tmin);
    fd.set("estimated_timeline_months_max", tmax);
    if (plan.treatment_goal_minutes_override != null) {
      fd.set(
        "treatment_goal_minutes_override",
        String(plan.treatment_goal_minutes_override),
      );
    }
    startTransition(async () => {
      const r = await action(fd);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setEditing(false);
    });
  }

  function cancel() {
    setPractitioner(plan.practitioner_notes ?? "");
    setAreasDraft(
      plan.treatment_areas && plan.treatment_areas.length > 0
        ? [...plan.treatment_areas]
        : plan.primary_area
          ? [plan.primary_area]
          : [],
    );
    setTimelineMinDraft(
      plan.estimated_timeline_months_min != null
        ? String(plan.estimated_timeline_months_min)
        : "",
    );
    setTimelineMaxDraft(
      plan.estimated_timeline_months_max != null
        ? String(plan.estimated_timeline_months_max)
        : "",
    );
    setError(null);
    setEditing(false);
  }

  if (!editing) {
    return (
      <div className="flex flex-col gap-1.5 border-t border-neutral-200 pt-3 dark:border-neutral-800">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Notes
          </p>
          {!isClosed && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-[11px] text-neutral-500 hover:underline"
            >
              Edit
            </button>
          )}
        </div>
        {hasNotes ? (
          <div className="flex flex-col gap-2 text-xs">
            {plan.budget_notes && (
              <div>
                <p className="text-[11px] uppercase tracking-wider text-neutral-500">
                  Legacy plan budget note
                </p>
                <p className="whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
                  {plan.budget_notes}
                </p>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  Read-only. Current budget lives under Consultation &amp;
                  Skin/Hair.
                </p>
              </div>
            )}
            {plan.practitioner_notes && (
              <div>
                <p className="text-[11px] uppercase tracking-wider text-neutral-500">
                  Practitioner notes
                </p>
                <p className="whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
                  {plan.practitioner_notes}
                </p>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-neutral-500">
            No notes yet. These stay on the practitioner side.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-neutral-50 p-3 dark:border-neutral-700 dark:bg-neutral-900">
      <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
        Edit plan
      </p>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Treatment areas
        </span>
        <MultiAreaPicker
          selected={areasDraft}
          onChange={setAreasDraft}
          idPrefix={`plan-${plan.id}`}
        />
        <span className="text-[11px] text-neutral-500">
          Pick the areas this plan covers. Clearing leaves no area.
        </span>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Estimated treatment timeline
        </span>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={60}
            step={1}
            value={timelineMinDraft}
            onChange={(e) => setTimelineMinDraft(e.target.value)}
            placeholder="18"
            aria-label="Timeline minimum months"
            className="w-20 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <span className="text-sm text-neutral-600">to</span>
          <input
            type="number"
            min={1}
            max={60}
            step={1}
            value={timelineMaxDraft}
            onChange={(e) => setTimelineMaxDraft(e.target.value)}
            placeholder="24"
            aria-label="Timeline maximum months"
            className="w-20 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <span className="text-sm text-neutral-600">months</span>
        </div>
        <span className="text-[11px] text-neutral-500">
          An estimate, not a guarantee. Either side optional.
        </span>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Practitioner notes
        </span>
        <textarea
          rows={3}
          value={practitioner}
          onChange={(e) => setPractitioner(e.target.value)}
          placeholder="e.g. dense terminal hair on chin, expect plateau around month 4."
          className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
        <span className="text-[11px] text-neutral-500">
          Clinical reasoning or context for this plan.
        </span>
      </label>

      {error && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          onClick={submit}
          pending={pending}
          busyLabel="Saving…"
        >
          Save plan
        </Button>
        <Button variant="secondary" size="sm" onClick={cancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function PlannedVsActualBlock({
  plan,
}: {
  plan: TreatmentPlanWithStages;
}) {
  const pva = computePlannedVsActual(
    plan,
    plan.stages,
    {
      minutes: plan.actual_logged_minutes,
      sessionCount: plan.actual_session_count,
    },
  );

  const hasEstimate = pva.estimatedTotalMinutes != null;
  const hasAnything =
    hasEstimate || pva.actualLoggedMinutes > 0 || pva.actualSessionCount > 0;

  if (!hasAnything) return null;

  return (
    <div className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Progress
        </p>
        {pva.actualSessionCount > 0 && (
          <p className="text-[11px] text-neutral-500 tabular-nums">
            {pva.actualSessionCount}{" "}
            {pva.actualSessionCount === 1 ? "session" : "sessions"} logged
          </p>
        )}
      </div>

      {hasEstimate ? (
        <>
          <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-neutral-500">Estimated total treatment time</dt>
              <dd className="tabular-nums text-neutral-800 dark:text-neutral-200">
                {formatMinutes(pva.estimatedTotalMinutes!)}
              </dd>
            </div>
            <div>
              <dt className="text-neutral-500">Actual logged time</dt>
              <dd className="tabular-nums text-neutral-800 dark:text-neutral-200">
                {formatMinutes(pva.actualLoggedMinutes)}
              </dd>
            </div>
            <div>
              <dt className="text-neutral-500">Estimated remaining</dt>
              <dd className="tabular-nums text-neutral-800 dark:text-neutral-200">
                about {formatMinutes(pva.estimatedRemainingMinutes!)}
              </dd>
            </div>
          </dl>

          {pva.plannedVsActualPercent != null && (
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800"
              role="progressbar"
              aria-valuenow={pva.plannedVsActualPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Estimated progress"
            >
              <div
                className="h-full bg-emerald-500"
                style={{ width: `${pva.plannedVsActualPercent}%` }}
              />
            </div>
          )}

          <p className="text-[11px] text-neutral-500">
            Based on logged sessions. Estimates change as treatment
            progresses.
          </p>
        </>
      ) : (
        <>
          {pva.actualLoggedMinutes > 0 && (
            <p className="text-xs text-neutral-700 dark:text-neutral-300 tabular-nums">
              <span className="text-neutral-500">Actual logged time:</span>{" "}
              {formatMinutes(pva.actualLoggedMinutes)}
            </p>
          )}
          <p className="text-[11px] text-neutral-500">
            Add schedule stages to enable estimated progress.
          </p>
        </>
      )}
    </div>
  );
}
