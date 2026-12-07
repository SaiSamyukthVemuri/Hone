"use client";

import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { useReportDraft } from "./draft-registry";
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

// MPX-03 — recording what the machine showed.
//
// WHAT CHANGED, AND WHY THE OLD RULE IS GONE. Until the storage migration
// landed this panel deliberately rendered no inputs: there were no reading
// columns, and a clinical form that accepted numbers and then dropped them
// would be worse than one that did not ask. The columns exist now, so the
// inputs appear - and the tests that asserted "no input anywhere" were
// REPLACED rather than deleted, with assertions that inputs exist only once a
// machine is chosen and that saving goes through the owner-gated command.
//
// FIELDS COME FROM THE MODEL, NOT FROM THIS FILE. The inputs are generated from
// `nativeFieldGroups`, so the labels, the native units and the decimal
// precision are the machine's own and this component knows nothing about any
// particular machine.
//
// WHAT IT REFUSES TO DO. It does not clamp, round, or reject a value for being
// outside a documented range: a reading is what the practitioner saw. Advisory
// text is shown beside the field, and the only input it will not submit is one
// that is not a finite number - which is malformed rather than surprising.
// Server-side, `recordReadingsAction` validates the field against the model and
// the database refuses a block or machine in another studio.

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
      /**
       * EXACTLY ONE OF THE TWO (Codex, #860 4305780322). `groupKey` revises a
       * group the database already holds; `newGroupRef` is this form's own
       * local placeholder for one it does not, and the database issues the
       * real key. The form no longer mints identities.
       */
      groupKey: string | null;
      newGroupRef: string | null;
      channels: number[];
      readings: ReadingSubmission[];
    }>;
    /**
     * The recorded group keys this draft was built from, for the staleness
     * refusal (Codex, #860 4305780322). The action compares them; this form
     * only reports what it saw.
     */
    expectedGroupKeys?: string[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    /**
     * WHY it failed, where the distinction changes what happens next.
     *
     * `"unknown"` means the write MAY have committed - a transport failure
     * that arrived in PostgREST's `error` rather than as a throw. It must
     * reach the same outcome a throw does, or the draft unfreezes, the
     * retry key is released, and the next save appends a duplicate
     * immutable capture (Codex, #860 4301722737).
     */
    code?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
  }>;
  mintKey?: () => string;
  submissionHeld?: boolean;
};

function recordedKeysOf(
  recorded: readonly RecordedGroupIdentity[],
): string[] {
  return [...new Set(recorded.map((g) => g.groupKey))].sort();
}

/**
 * "Needs attention" on the visit card for a readings save: not while a save is in flight, then when its outcome is unknown, or when it was
 * refused and nothing is recorded. Pure so the truth table is pinned directly (the unresolved term is only reachable with `recorded` true, a
 * revision, which this surface's mounted tests cannot drive).
 */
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
}: MachineReadingEntryProps) {
  const fieldGroups = nativeFieldGroups(profile, mode);
  // SETTING GROUPS - probes sharing one set of values. One to begin with, which
  // is the entire surface for a model without channels.
  // SEEDED FROM WHAT IS ALREADY RECORDED, in this mount's scope.
  //
  // The initializer used to be a bare `firstGroup`, and that was the last way
  // into the identity defect: a reload of a block holding g1 and g2 offered
  // one fresh g1, so a change to the former g2 appended as a revision of g1
  // (Codex, #860 4294673722). `clearedForNextCapture` had already closed the
  // within-mount path; a reload has no mount-local state to preserve, so it
  // needs the identities to come from the RECORD.
  //
  // Lazy, so the scan runs once per mount rather than on every render - and
  // the mount is keyed by exactly this scope, so a device or mode change
  // remounts and re-seeds rather than carrying a stale layout across.
  const [groups, setGroups] = useState<SettingGroupDraft[]>(() =>
    groupsFromRecorded(recordedGroups, {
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

  /**
   * RE-SEED ALL THREE FROM THE RECORD, together.
   *
   * THE ONLY LEGITIMATE WAY TO OPEN THE NEXT CAPTURE (Codex, #860 4307735441,
   * 4307735445). Each of the three is a function of the recorded set, so
   * moving one alone leaves the form reasoning from two different snapshots -
   * which is exactly what shipped and what those two findings caught.
   *
   * THE ORDINAL NEVER GOES BACKWARDS. It is monotonic for the life of the
   * mount: a removed group's identity must never be reissued, so this takes
   * the HIGHER of what it already was and what the record now needs.
   */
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

  // `channelChoices` and `supportsDistinctGroups` moved with the fields they
  // drive; what stays here is what the SAVE needs to decide.
  const readiness = groups.map((g) => groupReadiness(fieldGroups, g));
  const partial = groups.filter((_, i) => readiness[i] === "partial");
  // CROSS-GROUP CONFLICTS, from the rule that already existed - and now
  // ENFORCED IN THE DATABASE TOO, by record_treatment_setup_submission. This
  // is no longer the only guard, and the comment used to say it was; it is
  // kept because warning her before a round trip is better than refusing her
  // after one, not because the database would otherwise miss it.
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

  // WHILE AN OUTCOME IS UNKNOWN, THE PAYLOAD IS FROZEN.
  //
  // `canEditDraft` has encoded this rule since the state machine was written
  // and was wired to NOTHING, so the controls stayed live through an
  // unresolved save (Codex, #860 4296029605). What that cost: the retry key
  // is preserved precisely so pressing Save again is safe, but the command
  // binds that key to a digest of the payload. Editing first makes the retry
  // a DIFFERENT payload under the same key, so a first attempt that did
  // commit refuses it as a mismatch - and a further edit then mints a new
  // key, which appends a second capture of settings entered once. The
  // promise "press Save again" is only honest while the thing being saved
  // cannot change underneath it.
  // THE FREEZE STARTS AT SUBMIT, not when the answer comes back (Codex,
  // #860 4305022472). `pending` is the request's own duration, and the
  // payload was already snapshotted when it began.
  const frozen = !canEditDraft(save, pending);

  const transportHold = pending || save.unresolved;

  // NOT AFTER AN ACKNOWLEDGED SAVE. The typed values stay in `groups`
  // until the practitioner starts a new capture, but they are RECORDED by then: the page must
  // stop saying Unsaved and stop warning on leave. A save still in flight or of unknown outcome
  // is not recorded, so it keeps counting.
  const hasDraft =
    !save.recorded &&
    groups.some((g) => Object.values(g.values).some((v) => String(v ?? "").trim() !== ""));
  // REPORTED AS LEVELS TO THE HOST'S REGISTRY (draft-registry.tsx): the current flags on every change of their value, removed on unmount only.
  // The controls that can destroy this save's retry key are outside this component, and they read the registry's derived view.
  useReportDraft({ draft: hasDraft, unresolved: transportHold });
  useReportVisitDraft(`readings:${useId()}`, {
    machine: null,
    draftAreas: [],
    unsaved: false,
    attention: readingsSaveNeedsAttention({ pending, ...save }),
  });

  const editDraft = (f: (prev: SettingGroupDraft[]) => SettingGroupDraft[]) => {
    // REFUSED AT THE HANDLER TOO, not only at the controls. Disabling the
    // controls is what the practitioner sees; this is what makes the payload
    // actually immutable, so a control that is ever added without the
    // `frozen` wiring cannot corrupt a retry. Belt and braces is the right
    // shape here because the failure is a duplicate clinical capture.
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
    // ONE CALL, EVERY GROUP. The loop this replaced had to carry the
    // consequence of several calls: with two groups the first could succeed
    // and the second fail, and "saved" and "could not save" were both false.
    // That state is unreachable now - record_treatment_setup_submission is one
    // transaction, so either every group committed or none did.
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
      // THE TRANSPORT FAILED, SO THE ANSWER IS UNKNOWN - not failed. The write
      // may well have committed. This used to end in "reload the chart to see
      // what committed", because a blind retry would have appended a second
      // immutable capture. With the key above, the retry is safe and is
      // offered instead (Codex, ef45a4b0 and #860 6157725545).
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
        {/*
          THE SCHEMA CHANGED UNDER THIS COPY, TWICE, AND IT HAS TRACKED BOTH.

          Originally it claimed "a change of setting is recorded as a new
          reading", which the write-once schema refused. That was corrected to
          say settings could not be overwritten and to send the practitioner to
          free-text notes. Append-only revision CAPTURES then shipped, which
          makes that second version wrong in the opposite direction: the
          structured path now exists, and sending her to prose throws it away
          (Codex, 752a7ef6).

          So: say what is true - the capture is permanent and a change is a NEW
          capture - and give her the control to make one, rather than requiring
          a page reload to reach a path the database supports.
        */}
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
              // A NEW capture, not an edit of the last one. Values AND channel
              // associations are cleared deliberately: pre-filling either from
              // the previous capture would invite a practitioner to submit
              // settings she has not re-read off the machine, or to assert she
              // ran the same probes, which is the opposite of what a reading
              // is.
              //
              // THE IDENTITIES ARE RE-SEEDED FROM THE DATABASE, not carried
              // over from the draft (Codex, #860 4307523224).
              //
              // THE DEFECT. `clearedForNextCapture` preserves each group's
              // `recorded` flag, and in a previously EMPTY scope every group
              // is `recorded: false`. The database issues the real keys and
              // the command's result carries no placeholder-to-key mapping, so
              // after the first save the draft still held groups claiming to
              // be NEW. The next "Record a setting change" therefore sent
              // `new_group_ref` again and was issued ANOTHER key at revision
              // 1 - and `latest_setup_for_client` returns the newest capture
              // PER GROUP KEY, so guidance then offered both as separate
              // probes. The same corruption as 4290452715, reached from the
              // other end: there the identity shifted, here it never settled.
              //
              // WHY THE PROP IS TRUSTWORTHY HERE. `recordAndCount` in
              // machine-first-setup-connected AWAITS `readingsForBlockAction`
              // and updates `recordedSetup` BEFORE returning this call's
              // result, so by the time this button can be clicked the prop
              // already carries the issued keys. It is not a `router.refresh`
              // race.
              //
              // AND THE 4290452715 REPAIR IS KEPT, more strongly than before:
              // `groupsFromRecorded` returns one group per RECORDED key with
              // values and channels cleared, so after a save of two groups the
              // form still offers two - but under the keys the database
              // actually holds rather than the placeholders this mount
              // invented.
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
      {/*
        THE FIELDS, SHARED WITH THE CREATE-MODE SURFACE. Moved out verbatim so
        one set of inputs serves both save paths; the render lock in
        tests/components/machine-reading-entry-render.test.ts pins that the
        move changed nothing.
      */}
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
          {/*
            THE LABEL SAYS WHICH ACTION THIS IS. After an unresolved attempt
            the only safe thing to do is retry THE SAME SAVE, and calling that
            "Save these settings" would read as starting a new one - the exact
            thing that would record the treatment twice if the first attempt
            did commit.
          */}
          {save.unresolved ? "Try saving again" : "Save these settings"}
        </Button>
        {!ready && partial.length === 0 && awaitingConfirmation.length === 0 && (
          <span className="text-xs text-neutral-500">
            Enter every required field before saving.
          </span>
        )}
        {issues.length > 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-500" role="status">
            {/*
              NAMED HERE SO SHE SEES IT BEFORE A ROUND TRIP, not because this
              is the only guard. It used to be: each call carried its own
              duplicate-free channel array, so two groups claiming the same
              probe were two individually VALID calls that the database could
              not see as related, and a UI check was bypassed by anything
              calling the RPC directly. record_treatment_setup_submission
              refuses it now (#860 6157725545). Both are kept deliberately -
              one for the practitioner, one for the record.
            */}
            {issues[0]!.problem}
          </span>
        )}
        {partial.length > 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-500" role="status">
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
