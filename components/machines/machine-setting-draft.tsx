"use client";

import { useEffect, useRef, useState } from "react";

import { useReportDraft } from "./draft-registry";
import { useReportOpenReadings } from "./kept-readings";
import type { ReadingsTarget } from "@/lib/machines/kept-readings";
import { RangeConfirmationList } from "./range-confirmation-list";
import { machineDraftHasEntries } from "@/lib/machines/pending-setup";
import { SettingDraftFields } from "./setting-draft-fields";
import {
  pruneConfirmations,
  rangeConfirmationBlocking,
  rangeWarningsForDraft,
} from "@/lib/machines/range-warnings";
import {
  assembleGroupSubmissions,
  draftBlocking,
  firstGroup,
  highestOrdinal,
  toggleChannel,
  type SettingGroupDraft,
} from "@/lib/machines/setting-groups";
import { nativeFieldGroups } from "@/lib/machines/charting";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";
import type { GroupSubmission } from "@/lib/machines/setting-groups";

export type ParkedSettingDraft = { groups: SettingGroupDraft[]; groupOrdinal: number; confirmed: string[]; edited?: boolean };

export type MachineSettingDraftProps = {
  frozen?: boolean;
  profile: MachineProfile;
  mode: MachineMode;
  restore?: ParkedSettingDraft | null;
  target?: ReadingsTarget | null;
  onPark?: (parked: ParkedSettingDraft) => void;
  onDraftChange: (draft: {
    groups: GroupSubmission[];
    blocking: string | null;
  }) => void;
};

export function MachineSettingDraftReset({
  onSettingDraft,
}: {
  onSettingDraft: (draft: null) => void;
}) {
  useEffect(() => {
    onSettingDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

export function MachineSettingDraft({
  profile,
  mode,
  onDraftChange,
  frozen = false,
  restore = null,
  target = null,
  onPark,
}: MachineSettingDraftProps) {
  const fieldGroups = nativeFieldGroups(profile, mode);
  const [groups, setGroups] = useState<SettingGroupDraft[]>(restore ? () => restore.groups : firstGroup);

  useEffect(() => {
    if (restore) report(restore.groups, new Set(restore.confirmed));
    else onDraftChange({ groups: [], blocking: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [groupOrdinal, setGroupOrdinal] = useState(() => (restore ? Math.max(restore.groupOrdinal, restore.groups.length + 1, highestOrdinal(restore.groups)) : 1));

  const [copied] = useState(() => (restore && !restore.edited ? JSON.stringify(restore.groups) : null));
  const isEdited = (next: SettingGroupDraft[]) => JSON.stringify(next) !== copied;
  useReportOpenReadings({ target, groups, groupOrdinal, edited: isEdited(groups) });

  const [hasEntries, setHasEntries] = useState(false);
  const ordinalRef = useRef(1);
  ordinalRef.current = groupOrdinal;
  useReportDraft({ draft: hasEntries, unresolved: false });
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set(restore?.confirmed ?? []));
  const confirmedRef = useRef(confirmed);
  confirmedRef.current = confirmed;
  const warnings = rangeWarningsForDraft(profile, mode, groups);

  const report = (
    next: SettingGroupDraft[],
    ticks: ReadonlySet<string> = confirmedRef.current,
  ) => {
    const nextWarnings = rangeWarningsForDraft(profile, mode, next);
    const live = pruneConfirmations(ticks, nextWarnings);
    const payload = {
      groups: assembleGroupSubmissions(fieldGroups, next),
      blocking:
        draftBlocking(profile, fieldGroups, next) ??
        rangeConfirmationBlocking(nextWarnings, live),
    };
    setHasEntries(machineDraftHasEntries(payload));
    onPark?.({ groups: next, groupOrdinal: Math.max(ordinalRef.current, highestOrdinal(next)), confirmed: [...live], edited: isEdited(next) });
    onDraftChange(payload);
  };

  const editDraft = (f: (prev: SettingGroupDraft[]) => SettingGroupDraft[]) => {
    if (frozen) return;
    setGroups((prev) => {
      const next = f(prev);
      const live = pruneConfirmations(
        confirmedRef.current,
        rangeWarningsForDraft(profile, mode, next),
      );
      if (live !== confirmedRef.current) setConfirmed(live);
      report(next, live);
      return next;
    });
  };

  const setValue = (groupId: string, k: string, v: string) =>
    editDraft((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, values: { ...g.values, [k]: v } } : g)),
    );

  const flipChannel = (groupId: string, channel: number) =>
    editDraft((prev) =>
      prev.map((g) => (g.id === groupId ? toggleChannel(g, channel, profile) : g)),
    );

  return (
    <div className="flex flex-col gap-3" data-testid="machine-setting-draft">
      <p data-field-help="" className="text-xs text-neutral-500" data-testid="setting-draft-note">
        These settings are saved together with the treatment area.
      </p>

      <SettingDraftFields
        frozen={frozen}
        profile={profile}
        mode={mode}
        groups={groups}
        groupOrdinal={groupOrdinal}
        editDraft={editDraft}
        onAdvanceOrdinal={() => setGroupOrdinal((n) => n + 1)}
        setValue={setValue}
        flipChannel={flipChannel}
      />

      <RangeConfirmationList
        warnings={warnings}
        confirmed={confirmed}
        disabled={frozen}
        labelFor={(w) =>
          fieldGroups
            .flatMap((fg) => fg.fields)
            .find((f) => f.key === w.fieldKey && f.stageKey === w.stageKey)?.label ??
          w.fieldKey
        }
        onToggle={(key, next) => {
          if (frozen) return;
          const out = new Set(confirmed);
          if (next) out.add(key);
          else out.delete(key);
          setConfirmed(out);
          report(groups, out);
        }}
      />
    </div>
  );
}
