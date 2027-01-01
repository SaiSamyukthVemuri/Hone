"use client";

import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { useStudioClockUpdates } from "@/components/studio-clock";
import { memo, useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { StudioTimedBlock } from "@/lib/types/database";
import {
  formatInZone,
  formatTimeForStudio,
  isAllDayInterval,
  localDateString,
  localTimeString,
  type TimeFormat,
} from "@/lib/booking/tz";
import {
  createTimedBlockAction,
  deleteTimedBlockAction,
  updateTimedBlockAction,
} from "./actions";
import {
  ScopeField,
  scopeRowLabel,
  type ScopeDirectory,
  type ScopeSelectable,
  type ViewScope,
} from "./ScopeField";
import { SectionLabel } from "@/components/ui/section-label";
import { actionFailureMessage } from "@/lib/actions/action-result";

type Props = {
  studioTimezone: string;
  timeFormat: TimeFormat;
  todayLocal: string;
  blocks: ReadonlyArray<StudioTimedBlock>;
  capacityOn?: boolean;
  viewScope?: ViewScope;
  selectable?: ReadonlyArray<ScopeSelectable>;
  directory?: ScopeDirectory;
};

const CATEGORIES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "lunch", label: "Lunch" },
  { value: "break", label: "Break" },
  { value: "meeting", label: "Meeting" },
  { value: "emergency", label: "Emergency" },
  { value: "personal", label: "Personal" },
  { value: "training", label: "Training" },
  { value: "admin", label: "Admin" },
  { value: "other", label: "Other" },
];

function formatCategory(c: string): string {
  return CATEGORIES.find((x) => x.value === c)?.label ?? c;
}

function formatLocal(
  iso: string,
  tz: string,
  format: TimeFormat,
): { date: string; time: string } {
  const d = new Date(iso);
  const date = formatInZone(d, tz, "en-CA", { year: "numeric", month: "short", day: "numeric" });
  const time = formatTimeForStudio(d, tz, format);
  return { date, time };
}

const DEFAULT_START = "12:00";
const DEFAULT_END = "12:30";
const DEFAULT_CATEGORY = "meeting";

export function TimedBlocksSection(props: Props) {
  const {
    studioTimezone,
    todayLocal,
    blocks,
    capacityOn = false,
    viewScope = { kind: "studio" },
    selectable = [],
    directory = {},
  } = props;
  const defaultScope =
    viewScope.kind === "practitioner" ? viewScope.practitionerId : "";
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<string | null>(null);
  const router = useRouter();
  const [date, setDate] = useState(todayLocal);
  const [startLocal, setStartLocal] = useState(DEFAULT_START);
  const [endLocal, setEndLocal] = useState(DEFAULT_END);
  const [category, setCategory] = useState(DEFAULT_CATEGORY);
  const [privateNote, setPrivateNote] = useState("");
  const [scope, setScope] = useState<string>(defaultScope);
  const [allDay, setAllDay] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [mountDay] = useState(todayLocal);
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const timeKey = [date, startLocal, endLocal, String(allDay)].join(" ");
  const [openedTimeKey, setOpenedTimeKey] = useState<string | null>(null);
  const fieldsKey = [date, startLocal, endLocal, category, privateNote, String(allDay), scope].join("\u0000");
  useUnsavedChangesGuard(
    "availability-timed-block",
    editingId != null
      ? fieldsKey !== openedKey
      : date !== mountDay ||
          startLocal !== DEFAULT_START ||
          endLocal !== DEFAULT_END ||
          category !== DEFAULT_CATEGORY ||
          privateNote !== "" ||
          allDay ||
          scope !== defaultScope,
  );

  const resetForm = useCallback(() => {
    setEditingId(null);
    setOpenedKey(null);
    setEditingVersion(null);
    setDate(todayLocal);
    setStartLocal(DEFAULT_START);
    setEndLocal(DEFAULT_END);
    setCategory(DEFAULT_CATEGORY);
    setPrivateNote("");
    setAllDay(false);
    setScope(defaultScope);
    setError(null);
  }, [defaultScope, todayLocal]);

  function onSubmit() {
    setError(null);
    const fd = new FormData();
    if (editingId && timeKey === openedTimeKey) {
      fd.set("keep_time", "true");
    } else {
      fd.set("date", date);
      fd.set("start_local", startLocal);
      fd.set("end_local", endLocal);
      if (allDay) {
        fd.set("all_day", "true");
      }
    }
    fd.set("category", category);
    fd.set("private_note", privateNote);
    if (capacityOn) {
      fd.set("practitioner_id", scope);
    }

    if (editingId) {
      fd.set("id", editingId);
      if (editingVersion) fd.set("expected_updated_at", editingVersion);
    }
    startTransition(async () => {
      try {
        const result = editingId
          ? await updateTimedBlockAction(fd)
          : await createTimedBlockAction(fd);
        if (!result.ok) {
          setError(result.error);
          if ("stale" in result && result.stale) {
            router.refresh();
            resetForm();
            setError(result.error);
          }
          return;
        }
        resetForm();
      } catch (e) {
        setError(
          actionFailureMessage(
            e,
            editingId
              ? "Could not update this block, and it may not have saved. Check your connection, then check the list before trying again."
              : "Could not add this block, and it may not have saved. Check your connection, then check the list before trying again.",
          ),
        );
      }
    });
  }

  const onEdit = useCallback((b: StudioTimedBlock) => {
    setEditingId(b.id);
    setEditingVersion(b.updated_at);
    const openDate = localDateString(new Date(b.starts_at), studioTimezone);
    setDate(openDate);
    const wasAllDay = isAllDayInterval(b.starts_at, b.ends_at, studioTimezone);
    const openStart = wasAllDay ? DEFAULT_START : localTimeString(new Date(b.starts_at), studioTimezone);
    const openEnd = wasAllDay ? DEFAULT_END : localTimeString(new Date(b.ends_at), studioTimezone);
    setOpenedKey(
      [openDate, openStart, openEnd, b.category, b.private_note ?? "", String(wasAllDay), b.practitioner_id ?? ""].join("\u0000"),
    );
    setOpenedTimeKey([openDate, openStart, openEnd, String(wasAllDay)].join(" "));
    setAllDay(wasAllDay);
    setStartLocal(openStart);
    setEndLocal(openEnd);
    setCategory(b.category);
    setPrivateNote(b.private_note ?? "");
    setScope(b.practitioner_id ?? "");
    setError(null);
  }, [studioTimezone]);

  const onDelete = useCallback((id: string) => {
    const fd = new FormData();
    fd.set("id", id);
    const listed = blocks.find((b) => b.id === id);
    if (listed) fd.set("expected_updated_at", listed.updated_at);
    startTransition(async () => {
      try {
        const result = await deleteTimedBlockAction(fd);
        if (!result.ok) {
          setError(result.error);
          if ("stale" in result && result.stale) router.refresh();
          return;
        }
        if (editingId === id) {
          resetForm();
        }
      } catch (e) {
        setError(actionFailureMessage(e, "Could not remove this block. Check your connection and try again."));
      }
    });
  }, [blocks, editingId, resetForm, router, startTransition]);

  const submitLabel = editingId
    ? pending
      ? "Saving…"
      : "Save changes"
    : pending
      ? "Saving…"
      : "Add block";

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 id="block-time" className="scroll-mt-24 text-xl font-medium">
          Block time
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          One-off lunch, meeting, emergency, or personal time. Block details
          and notes are private to your studio; clients only see the slot as
          unavailable.
        </p>
      </div>

      <div className="grid gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 md:grid-cols-[1fr_1fr_1fr_1fr] dark:border-neutral-800 dark:bg-neutral-900">
        {editingId && (
          <div className="md:col-span-4 -mt-1 rounded bg-neutral-100 px-2 py-1 text-xs uppercase tracking-wider text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
            Editing block
          </div>
        )}
        <label className="flex flex-col gap-1.5">
          <SectionLabel>
            Date
          </SectionLabel>
          <input
            type="date"
            value={date}
            min={todayLocal}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          />
        </label>
        <label className="flex items-start gap-2 self-end text-xs md:col-span-1">
          <input
            type="checkbox"
            checked={allDay}
            onChange={(e) => setAllDay(e.target.checked)}
            className="mt-0.5 h-4 w-4 flex-none rounded border-neutral-400"
          />
          <span className="flex flex-col">
            <SectionLabel>
              All day
            </SectionLabel>
            <span className="text-[11px] text-neutral-500">
              Block the entire day
            </span>
          </span>
        </label>
        <label className="flex flex-col gap-1.5">
          <SectionLabel>
            Start
          </SectionLabel>
          <input
            type="time"
            value={startLocal}
            step={300}
            disabled={allDay}
            onChange={(e) => setStartLocal(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <SectionLabel>
            End
          </SectionLabel>
          <input
            type="time"
            value={endLocal}
            step={300}
            disabled={allDay}
            onChange={(e) => setEndLocal(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <SectionLabel>
            Category
          </SectionLabel>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          >
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        {capacityOn && (
          <div className="md:col-span-2">
            <ScopeField
              value={scope}
              onChange={setScope}
              selectable={selectable}
              directory={directory}
              disabled={pending}
            />
          </div>
        )}
        <label className="flex flex-col gap-1.5 md:col-span-4">
          <SectionLabel>
            Private note (optional)
          </SectionLabel>
          <input
            type="text"
            value={privateNote}
            onChange={(e) => setPrivateNote(e.target.value)}
            placeholder="Not shown to clients"
            className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          />
        </label>
        <div className="md:col-span-4 flex items-center justify-between gap-3">
          {error && (
            <span className="text-sm text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                disabled={pending}
                className="rounded-md border border-neutral-300 px-4 py-1.5 text-sm font-medium hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={onSubmit}
              disabled={pending}
              className="rounded-md bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              {submitLabel}
            </button>
          </div>
        </div>
      </div>

      {blocks.length > 0 && (
        <TimedBlockList
          source={props}
          editingId={editingId}
          pending={pending}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      )}
    </section>
  );
}

const TimedBlockList = memo(function TimedBlockList({
  source,
  editingId,
  pending,
  onEdit,
  onDelete,
}: {
  source: Props;
  editingId: string | null;
  pending: boolean;
  onEdit: (block: StudioTimedBlock) => void;
  onDelete: (id: string) => void;
}) {
  const { blocks, studioTimezone, timeFormat, capacityOn, directory = {} } = source;
  useStudioClockUpdates();

  return (
    <ul className="flex flex-col divide-y divide-neutral-200 overflow-hidden rounded-md border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
      {blocks.map((b) => {
        const startFmt = formatLocal(b.starts_at, studioTimezone, timeFormat);
        const endFmt = formatLocal(b.ends_at, studioTimezone, timeFormat);
        const isEditing = editingId === b.id;
        return (
          <li
            key={b.id}
            className={
              "flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm " +
              (isEditing
                ? "bg-neutral-50 dark:bg-neutral-900"
                : "")
            }
          >
            <span className="flex items-baseline gap-3">
              <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
                {formatCategory(b.category)}
              </span>
              <span className="font-medium">{startFmt.date}</span>
              <span className="text-neutral-500">
                {startFmt.time} to {endFmt.time}
              </span>
              {capacityOn && (
                <span className="text-[11px] text-neutral-400">
                  {scopeRowLabel(b.practitioner_id, directory)}
                </span>
              )}
              {b.private_note && (
                <span className="text-neutral-500 italic">
                  {b.private_note}
                </span>
              )}
            </span>
            <span className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onEdit(b)}
                disabled={pending}
                className="text-xs text-neutral-500 hover:text-neutral-900 disabled:opacity-50 dark:hover:text-neutral-100"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => onDelete(b.id)}
                disabled={pending}
                className="text-xs text-neutral-500 hover:text-red-600 disabled:opacity-50"
              >
                Delete
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
});
