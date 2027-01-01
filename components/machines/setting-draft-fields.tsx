"use client";

import { useId } from "react";
import { DocumentReview } from "@/components/document-review/DocumentReview";
import { supportsDisplay } from "@/lib/document-review/supported";

import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import { nativeFieldGroups, type FieldGroup } from "@/lib/machines/charting";
import { hidesFieldNotes } from "@/lib/machines/entry-policy";
import { isMultiplexEntry, multiplexEntryField } from "@/lib/machines/multiplex-entry";
import { NewViewHint, useChartingView } from "@/components/charting-view-context";
import {
  addGroup,
  channelChoices,
  draftKey,
  groupReadiness,
  supportsDistinctGroups,
  type SettingGroupDraft,
} from "@/lib/machines/setting-groups";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";

export type SettingDraftFieldsProps = {
  profile: MachineProfile;
  mode: MachineMode;
  groups: SettingGroupDraft[];
  groupOrdinal: number;
  editDraft: (f: (prev: SettingGroupDraft[]) => SettingGroupDraft[]) => void;
  onAdvanceOrdinal: () => void;
  setValue: (groupId: string, key: string, value: string) => void;
  flipChannel: (groupId: string, channel: number) => void;
  frozen?: boolean;
};

function settingParts(fieldGroups: readonly FieldGroup[]): FieldGroup[][] {
  const stages = fieldGroups.filter((g) => g.fields.some((f) => f.stageKey !== null));
  const rest = fieldGroups.filter((g) => !stages.includes(g));
  if (stages.length < 2) return fieldGroups.map((g) => [g]);
  const readouts = rest.filter((g) => g.fields.every((f) => !f.editable));
  return [...rest.filter((g) => !readouts.includes(g)).map((g) => [g]), stages, ...readouts.map((g) => [g])];
}

export function SettingDraftFields({
  profile,
  mode,
  groups,
  groupOrdinal,
  editDraft,
  onAdvanceOrdinal,
  setValue,
  flipChannel,
  frozen = false,
}: SettingDraftFieldsProps) {
  const fieldGroups = nativeFieldGroups(profile, mode);
  const uid = useId();
  const parts = settingParts(fieldGroups);
  const channels = channelChoices(profile);
  const canAdd = supportsDistinctGroups(profile);
  const readiness = groups.map((g) => groupReadiness(fieldGroups, g));
  const isNew = useChartingView() === "new";
  const oneGroup = isNew && groups.length === 1;
  const oneGrid = oneGroup && isMultiplexEntry(profile.profileId, mode.key);
  const oneRow = oneGroup && !oneGrid && channels.length === 0 && parts.length === 1 && parts[0]!.length === 1;
  const flat = oneGrid || oneRow;

  return (
    <>
      {process.env.NEXT_PUBLIC_HONE_DOCUMENT_REVIEW === "1" && !frozen && !mode.captureHold &&
        profile.availability === "active" && mode.availability === "active" &&
        supportsDisplay(profile.profileId, profile.version, mode.key) && (
          <DocumentReview
            key={`${profile.profileId}:${profile.version}:${mode.key}`}
            kind="machine"
            selected={{ profileId: profile.profileId, version: profile.version, modeKey: mode.key }}
          />
        )}
      {mode.captureHold && (
        <p role="status" className="text-sm text-neutral-600" data-testid="native-control-pending">
          {mode.captureHold}
        </p>
      )}
      {groups.map((setting, settingIndex) => (
        <div
          key={setting.id}
          data-entry-grid={oneGrid ? "" : undefined}
          data-entry-line={oneRow ? "" : undefined}
          className={
            flat ? "contents" : groups.length > 1
              ? "@container flex flex-col gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800"
              : "@container flex flex-col gap-3"
          }
          data-testid={`setting-group-${setting.id}`}
        >
          {groups.length > 1 && (
            <div className="flex items-baseline justify-between gap-2">
              <SectionLabel size="caption">
                Setting group {settingIndex + 1}
              </SectionLabel>
              {readiness[settingIndex] === "empty" && (
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    editDraft((prev) => prev.filter((g) => g.id !== setting.id))
                  }
                  disabled={frozen}
                  data-testid={`setting-group-remove-${setting.id}`}
                >
                  Remove
                </Button>
              )}
            </div>
          )}

          {channels.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-neutral-600 dark:text-neutral-400">
                {profile.channels!.nativeLabel}s these settings applied to
              </span>
              <div className="flex flex-wrap gap-2">
                {channels.map((c) => {
                  const on = setting.channels.includes(c);
                  return (
                    <Button
                      key={c}
                      type="button"
                      variant={on ? "primary" : "secondary"}
                      size="sm"
                      aria-pressed={on}
                      onClick={() => flipChannel(setting.id, c)}
                      disabled={frozen}
                      data-testid={`setting-group-${setting.id}-channel-${c}`}
                    >
                      {c}
                    </Button>
                  );
                })}
              </div>
              {setting.channels.length === 0 && (
                <span
                  className="text-xs text-neutral-500"
                  data-testid={`setting-group-${setting.id}-no-channels`}
                >
                  No {profile.channels!.nativeLabel.toLowerCase()} recorded for this
                  group. This is saved as no association, not as every{" "}
                  {profile.channels!.nativeLabel.toLowerCase()}.
                </span>
              )}
            </div>
          )}

          {parts.map((part) => (
            <div key={part[0]!.key} className={part.length > 1 && !oneGrid ? "grid gap-3 @lg:grid-cols-2 @3xl:flex" : "contents"}>
              {part.map((fieldGroup) => {
                const headingId = `${uid}-${setting.id}-${fieldGroup.key}`;
                const staged = part.length > 1;
                const readout = !staged && parts.some((p) => p.length > 1) && fieldGroup.fields.every((f) => !f.editable);
                const notes = hidesFieldNotes(profile.profileId, mode.key)
                  ? []
                  : fieldGroup.fields.flatMap((f) => f.advisory.map((note, i) => ({ id: `${headingId}-${f.key}-${i}`, field: f, note })));
                const hint = fieldGroup.fields.some((f) => f.key === "displayed_el" || f.key === "displayed_ul") ? (
                  <NewViewHint testId="new-view-hint-blank">Enter the displayed readings. Blank stays blank.</NewViewHint>
                ) : null;
                return (
                  <div
                    key={fieldGroup.key}
                    role="group"
                    aria-labelledby={headingId}
                    className={flat ? "contents" : staged ? "flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface p-3 @3xl:basis-0" : "flex flex-col gap-2"}
                    style={staged && !oneGrid ? { flexGrow: fieldGroup.fields.length } : undefined}
                  >
                    <SectionLabel size="caption" className={readout || oneGrid || (isNew && !staged && fieldGroup.label === mode.nativeLabel) ? "sr-only" : undefined}><span id={headingId}>{fieldGroup.label}</span></SectionLabel>
                    {readout ? null : hint}
                    <div className={flat ? "contents" : staged ? "grid grid-cols-2 gap-x-3 gap-y-2 @3xl:auto-cols-fr @3xl:grid-flow-col @3xl:grid-cols-none" : "grid grid-cols-2 gap-x-3 gap-y-2 @lg:grid-cols-4"}>
                      {fieldGroup.fields.map((f) => {
                        const k = draftKey(fieldGroup.key, f);
                        const entry = oneGrid ? multiplexEntryField(f) : null;
                        const describedBy = notes.filter((n) => n.field === f).map((n) => n.id).join(" ") || undefined;
                        return (
                          <label key={k} data-entry-row={entry?.row} data-entry-field={entry ? f.key : undefined} className="flex min-w-0 flex-col justify-end gap-1">
                            {entry ? (
                              <span className="whitespace-nowrap text-sm font-medium">
                                <span data-short-label="">{entry.label}</span>
                                {f.optional && <span className="sr-only"> optional</span>}
                                {!f.editable && <span className="sr-only">, shown by the machine</span>}
                              </span>
                            ) : (
                            <span className="text-sm font-medium">
                              <span data-testid={`field-label-${f.key}`}>{f.label}</span>
                              {f.unit && !(f.unit === "count" && f.label.toLowerCase().includes("count")) && (
                                <>{" "}<span
                                  className="font-normal text-neutral-500"
                                  data-testid={`field-unit-${f.key}`}
                                >
                                  ({f.unit})
                                </span></>
                              )}
                              {f.optional && (
                                <>{" "}<span className="font-normal text-neutral-500">
                                  optional
                                </span></>
                              )}
                              {!f.editable && (
                                <>{" "}<span
                                  className="font-normal text-neutral-500"
                                  data-testid={`field-machine-shown-${f.key}`}
                                >
                                  shown by the machine
                                </span></>
                              )}
                            </span>
                            )}
                            {f.valueKind === "choice" ? (
                              <select
                                value={setting.values[k] ?? ""}
                                onChange={(e) => setValue(setting.id, k, e.target.value)}
                                disabled={frozen}
                                aria-describedby={describedBy}
                                data-testid={groups.length > 1 ? `reading-${setting.id}-${f.key}` : `reading-${f.key}`}
                                className="min-h-[44px] w-full min-w-0 rounded-md border border-neutral-300 px-3 py-2 text-base pointer-fine:text-sm"
                              >
                                <option value="">Choose…</option>
                                {f.choices?.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
                              </select>
                            ) : <input
                              type={f.valueKind === "text" ? "text" : "number"}
                              inputMode={f.valueKind === "text" ? "text" : "decimal"}
                              step={f.valueKind === "text" ? undefined : f.decimals === 0 ? 1 : 1 / 10 ** f.decimals}
                              value={setting.values[k] ?? ""}
                              onChange={(e) => setValue(setting.id, k, e.target.value)}
                              disabled={frozen}
                              placeholder={entry && f.optional ? "Optional" : undefined}
                              aria-describedby={describedBy}
                              data-testid={
                                groups.length > 1
                                  ? `reading-${setting.id}-${f.key}`
                                  : `reading-${f.key}`
                              }
                              className="min-h-[44px] w-full min-w-0 rounded-md border border-neutral-300 px-3 py-2 text-base pointer-fine:text-sm dark:border-neutral-700 dark:bg-neutral-950"
                            />}
                          </label>
                        );
                      })}
                      {readout && hint ? <div className={oneGrid ? "sr-only" : "self-end pb-3 @lg:col-span-3"}>{hint}</div> : null}
                    </div>
                    {notes.map((n) => (
                      <p key={n.id} className="text-xs text-neutral-500">
                        <span className="font-medium">{n.field.label}:</span> <span id={n.id}>{n.note}</span>
                      </p>
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ))}

      {frozen && (
        <p
          className="text-xs text-amber-700 dark:text-amber-500"
          role="status"
          data-testid="setting-draft-frozen"
        >
          These settings are held while the last save is confirmed. The values
          cannot change until then, because the retry has to be the same save.
          Editing would make it a new one.
        </p>
      )}

      {canAdd && (
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              editDraft((prev) => addGroup(prev, groupOrdinal + 1));
              onAdvanceOrdinal();
            }}
            disabled={frozen}
            data-testid="setting-group-add"
          >
            Add setting group
          </Button>
        </div>
      )}
    </>
  );
}
