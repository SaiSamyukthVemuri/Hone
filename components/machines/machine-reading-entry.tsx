"use client";

import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { useReportDraft } from "./draft-registry";
import { useChartingView } from "@/components/charting-view-context";
import { useReportOpenReadings } from "./kept-readings";
import type { KeptReadings, ReadingsTarget } from "@/lib/machines/kept-readings";
import { useReportVisitDraft } from "@/components/charting-visit-draft";
import { RangeConfirmationList } from "./range-confirmation-list";
import { SettingDraftFields } from "./setting-draft-fields";
import {
  rangeWarningsForDraft,
  unconfirmedWarnings,
  warningKey,
} from "@/lib/machines/range-warnings";
import {
  assembleGroupSubmissions,
  groupIssues,
  groupReadiness,
  groupsFromRecorded,
  highestOrdinal,
  toggleChannel,
  type RecordedGroupIdentity,
  type SettingGroupDraft,
} from "@/lib/machines/setting-groups";
import {
  afterDraftChanged,
  outcomeFromRecordResult,
  afterOutcome,
  afterRecordAnother,
  canEditDraft,
  canSubmit,
  initialSaveState,
  keyForSave,
  type SaveOutcome,
  type SaveState,
} from "@/lib/machines/save-attempt";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";
import type { ReadingSubmission } from "@/lib/machines/machine-queries";

export type MachineReadingEntryProps = {
  profile: MachineProfile;
  mode: MachineMode;
  blockId: string;
  deviceId: string;
  recordedGroups: readonly RecordedGroupIdentity[];
  onRecord: (input: {
    blockId: string;
    machineId: string;
    modeKey: string;
    idempotencyKey: string;
    groups: Array<{
      groupKey: string | null;
      newGroupRef: string | null;
      channels: number[];
      readings: ReadingSubmission[];
    }>;
    expectedGroupKeys?: string[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    code?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
  }>;
  mintKey?: () => string;
  submissionHeld?: boolean;
  target?: ReadingsTarget | null;
  restore?: KeptReadings | null;
};

function recordedKeysOf(
  recorded: readonly RecordedGroupIdentity[],
): string[] {
  return [...new Set(recorded.map((g) => g.groupKey))].sort();
}

export function readingsSaveNeedsAttention(s: { pending: boolean; unresolved: boolean; recorded: boolean; message: string | null }): boolean {
  return !s.pending && (s.unresolved || (!s.recorded && s.message !== null));
}

export function MachineReadingEntry({
  profile,
  mode,
  blockId,
  deviceId,
  recordedGroups,
  onRecord,
  mintKey,
  submissionHeld = false,
  target = null,
  restore = null,
}: MachineReadingEntryProps) {
  const newView = useChartingView() === "new";
  const fieldGroups = nativeFieldGroups(profile, mode);
  const [groups, setGroups] = useState<SettingGroupDraft[]>(() =>
    restore?.groups ?? groupsFromRecorded(recordedGroups, {
      deviceId,
      profileId: profile.profileId,
      profileVersion: profile.version,
      modeKey: mode.key,
    }),
  );
  const [groupOrdinal, setGroupOrdinal] = useState(() => highestOrdinal(groups));
  const [expectedGroupKeys, setExpectedGroupKeys] = useState<string[]>(() =>
    recordedKeysOf(recordedGroups),
  );

  const reseedFromRecord = () => {
    const seeded = groupsFromRecorded(recordedGroups, {
      deviceId,
      profileId: profile.profileId,
      profileVersion: profile.version,
      modeKey: mode.key,
    });
    setGroups(seeded);
    setGroupOrdinal((prev) => Math.max(prev, highestOrdinal(seeded)));
    setExpectedGroupKeys(recordedKeysOf(recordedGroups));
  };
  const [save, setSave] = useState<SaveState>(initialSaveState);
  const [pending, setPending] = useState(false);

  const readiness = groups.map((g) => groupReadiness(fieldGroups, g));
  const partial = groups.filter((_, i) => readiness[i] === "partial");
  const issues = groupIssues(profile, groups);
  const warnings = rangeWarningsForDraft(profile, mode, groups);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const warningKeys = warnings.map(warningKey).join("|");
  useEffect(() => {
    setConfirmed((prev) => {
      const live = new Set(warningKeys === "" ? [] : warningKeys.split("|"));
      const kept = [...prev].filter((k) => live.has(k));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [warningKeys]);
  const awaitingConfirmation = unconfirmedWarnings(warnings, confirmed);
  const ready =
    readiness.some((r) => r === "complete") &&
    partial.length === 0 &&
    issues.length === 0 &&
    awaitingConfirmation.length === 0 &&
    canSubmit(save);

  const frozen = !canEditDraft(save, pending);

  const transportHold = pending || save.unresolved;

  const hasDraft =
    !save.recorded &&
    groups.some((g) => Object.values(g.values).some((v) => String(v ?? "").trim() !== ""));
  useReportDraft({ draft: hasDraft, unresolved: transportHold });
  useReportOpenReadings({ target: save.recorded ? null : target, groups, groupOrdinal, edited: true });
  useReportVisitDraft(`readings:${useId()}`, {
    machine: null,
    draftAreas: [],
    unsaved: false,
    attention: readingsSaveNeedsAttention({ pending, ...save }),
  });

  const editDraft = (f: (prev: SettingGroupDraft[]) => SettingGroupDraft[]) => {
    if (frozen) return;
    setGroups(f);
    setSave(afterDraftChanged);
  };

  const setValue = (groupId: string, k: string, v: string) =>
    editDraft((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, values: { ...g.values, [k]: v } } : g)),
    );

  const flipChannel = (groupId: string, channel: number) =>
    editDraft((prev) =>
      prev.map((g) => (g.id === groupId ? toggleChannel(g, channel, profile) : g)),
    );

  async function submit() {
    if (submissionHeld) return;
    setPending(true);
    const submissions = assembleGroupSubmissions(fieldGroups, groups);

    const key = keyForSave(save, mintKey ?? (() => crypto.randomUUID()));
    setSave((prev) => ({ ...prev, key }));

    let outcome: SaveOutcome;
    try {
      const out = await onRecord({
        blockId,
        machineId: deviceId,
        modeKey: mode.key,
        idempotencyKey: key,
        groups: submissions,
        expectedGroupKeys,
      });
      outcome = outcomeFromRecordResult(out, submissions.length);
    } catch {
      outcome = { kind: "unknown" };
    } finally {
      setPending(false);
    }

    setSave((prev) => afterOutcome(prev, key, outcome));
  }

  if (save.recorded) {
    return (
      <div
        className="flex flex-col gap-2"
        data-testid="machine-reading-saved"
        role="status"
      >

        <p className="text-sm text-neutral-700 dark:text-neutral-300">
          {save.captures === 1
            ? "Settings saved to this treatment. This capture is permanent and cannot be edited."
            : `${save.captures} captures saved to this treatment. Each one is permanent and cannot be edited.`}{" "}
          If a setting changes during the treatment, record it as a new capture
          - the earlier one stays in the record.
        </p>
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={submissionHeld}
            onClick={() => {
              reseedFromRecord();
              setSave(afterRecordAnother);
            }}
            data-testid="machine-reading-record-change"
          >
            Record a setting change
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="machine-reading-entry">
      <SettingDraftFields
        profile={profile}
        mode={mode}
        groups={groups}
        groupOrdinal={groupOrdinal}
        editDraft={editDraft}
        onAdvanceOrdinal={() => setGroupOrdinal((n) => n + 1)}
        setValue={setValue}
        flipChannel={flipChannel}
        frozen={frozen}
      />

      <RangeConfirmationList
        warnings={warnings}
        confirmed={confirmed}
        disabled={frozen || pending}
        labelFor={(w) =>
          fieldGroups
            .flatMap((fg) => fg.fields)
            .find((f) => f.key === w.fieldKey && f.stageKey === w.stageKey)?.label ??
          w.fieldKey
        }
        onToggle={(key, next) =>
          setConfirmed((prev) => {
            const out = new Set(prev);
            if (next) out.add(key);
            else out.delete(key);
            return out;
          })
        }
      />

      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="primary"
          size="md"
          onClick={submit}
          disabled={pending || !ready || submissionHeld}
          pending={pending}
          busyLabel="Saving…"
          data-testid="machine-reading-save"
        >
          {save.unresolved ? "Try saving again" : "Save these settings"}
        </Button>
        {hasDraft && !frozen && (
          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={() => {
              reseedFromRecord();
              setSave(afterDraftChanged);
            }}
            data-testid="machine-reading-discard"
          >
            Discard these settings
          </Button>
        )}
        {!ready && partial.length === 0 && awaitingConfirmation.length === 0 && (
          <span className="text-xs text-neutral-500">
            {newView && !hasDraft && groups.some((g) => g.recorded)
              ? "Saved values are above. Fill in the fields only to record a change."
              : "Enter every required field before saving."}
          </span>
        )}
        {issues.length > 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-500" role="status">
            {issues[0]!.problem}
          </span>
        )}
        {partial.length > 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-500" role="status">
            {
}
            Setting group
            {partial.length > 1 ? "s " : " "}
            {partial
              .map((g) => groups.findIndex((x) => x.id === g.id) + 1)
              .join(", ")}{" "}
            {partial.length > 1 ? "are" : "is"} missing a required field.
          </span>
        )}
      </div>

      {save.message && (
        <p
          className={
            save.unresolved
              ? "text-xs text-amber-700 dark:text-amber-500"
              : "text-xs text-neutral-600 dark:text-neutral-400"
          }
          role="status"
          data-testid="machine-reading-message"
        >
          {save.message}
        </p>
      )}
    </div>
  );
}
