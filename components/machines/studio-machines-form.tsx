"use client";

import { useState, useTransition } from "react";
import { chooseDefault, draftsEqual, toggleMachine } from "@/lib/machines/studio-machines-draft";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";

export type StudioMachineRow = { modelId: string; group: "xCell" | "3G"; name: string; lock: string | null; unavailableModes: readonly string[]; several?: boolean };
export type StudioMachinesState = { enabled: string[]; defaultModel: string };
export type StudioMachinesResult = { ok: true; state: StudioMachinesState } | { ok: false; error: string; state?: StudioMachinesState };

type Props = {
  models: ReadonlyArray<StudioMachineRow>;
  initial: StudioMachinesState;
  save: (draft: StudioMachinesState) => Promise<StudioMachinesResult>;
  defaultUnitName?: string | null;
};

const GROUP_NOTE: Record<StudioMachineRow["group"], string | null> = {
  xCell: "Pur and Pro share the same chart settings",
  "3G": null,
};

export function StudioMachinesForm({ models, initial, save, defaultUnitName = null }: Props) {
  const [saved, setSaved] = useState<StudioMachinesState>(initial);
  const [draft, setDraft] = useState<StudioMachinesState>(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const initialSig = `${initial.enabled.join(",")}|${initial.defaultModel}`;
  const [seenSig, setSeenSig] = useState(initialSig);
  if (seenSig !== initialSig) {
    setSeenSig(initialSig);
    setSaved(initial);
    setDraft(initial);
  }
  const [pending, startTransition] = useTransition();
  const dirty = !draftsEqual(saved, draft);

  function edit(next: StudioMachinesState) {
    setRefusal(null);
    setMessage(null);
    setDraft(next);
  }

  function toggle(modelId: string, on: boolean) {
    const r = toggleMachine(draft, modelId, on);
    if (r.refused) {
      setMessage(null);
      setRefusal(r.refused);
      return;
    }
    edit({ enabled: [...r.draft.enabled], defaultModel: r.draft.defaultModel });
  }

  function onSave() {
    setRefusal(null);
    setMessage(null);
    const sent = { enabled: models.map((m) => m.modelId).filter((id) => draft.enabled.includes(id)), defaultModel: draft.defaultModel };
    startTransition(async () => {
      const res = await save(sent);
      if (res.ok) {
        setSaved(res.state);
        setDraft(res.state);
        setMessage({ ok: true, text: "Settings saved" });
        return;
      }
      if (res.state) {
        setSaved(res.state);
        setDraft(res.state);
      }
      setMessage({ ok: false, text: res.error });
    });
  }

  function onDiscard() {
    setRefusal(null);
    setDraft(saved);
    setMessage({ ok: true, text: "Changes discarded" });
  }

  const groups = [...new Set(models.map((m) => m.group))];
  const enabledModels = models.filter((m) => draft.enabled.includes(m.modelId));
  const defaultNote = defaultUnitName
    ? `New treatment areas start on ${defaultUnitName}, the default machine chosen below.`
    : draft.defaultModel === XCELL_PUR_PROFILE_ID && draft.enabled.length > 1
      ? "With a second machine on, new treatment areas start on the xCell only once the studio mostly charts on it."
      : models.some((m) => m.modelId === draft.defaultModel && m.several)
        ? "You have more than one of this machine, so the practitioner chooses for new treatment areas."
        : "Used for new treatment areas when no earlier machine applies.";
  const failed = message !== null && !message.ok;
  const statusText = failed ? message.text : dirty ? "Unsaved changes" : (message?.text ?? "");
  const statusTone = failed ? "text-red-700 dark:text-red-400" : "text-neutral-600 dark:text-neutral-400";

  return (
    <section
      aria-label="Machine settings"
      data-testid="studio-machines"
      className="overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
    >
      <div className="flex items-center justify-between gap-3 p-5">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">Dectro</h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">Apilus machines</p>
        </div>
        <span className="whitespace-nowrap text-sm text-neutral-600 dark:text-neutral-400" data-testid="studio-machines-count">
          {draft.enabled.length} of {models.length} enabled
        </span>
      </div>

      <div className="grid gap-2 border-t border-neutral-200 p-5 dark:border-neutral-800">
        <label htmlFor="studio-machine-default" className="text-sm font-semibold">Default machine</label>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{defaultNote}</p>
        <select
          id="studio-machine-default"
          data-testid="studio-machine-default"
          disabled={pending}
          value={draft.defaultModel}
          onChange={(e) => edit(chooseDefault(draft, e.target.value) as StudioMachinesState)}
          className="min-h-[44px] w-full max-w-sm rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          {enabledModels.map((m) => (
            <option key={m.modelId} value={m.modelId}>{m.name}</option>
          ))}
        </select>
        {refusal ? (
          <p role="alert" data-testid="studio-machines-default-refusal" className="rounded-lg bg-blue-50 p-2.5 text-xs text-blue-800 dark:bg-blue-950 dark:text-blue-200">
            {refusal}
          </p>
        ) : null}
      </div>

      {groups.map((group) => (
        <div key={group} data-machine-group={group}>
          <div
            data-testid={`studio-machines-group-${group}`}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-neutral-200 bg-neutral-50 px-5 py-2.5 dark:border-neutral-800 dark:bg-neutral-900"
          >
            <strong className="text-sm">{group}</strong>
            {GROUP_NOTE[group] ? <span className="text-xs text-neutral-600 dark:text-neutral-400">{GROUP_NOTE[group]}</span> : null}
          </div>
          {models.filter((m) => m.group === group).map((m) => {
            const on = draft.enabled.includes(m.modelId);
            const isDefault = draft.defaultModel === m.modelId;
            const locked = !on && m.lock !== null;
            const reason = locked ? m.lock : m.unavailableModes.length > 0 ? `Not published yet: ${m.unavailableModes.join(", ")}` : null;
            return (
              <div
                key={m.modelId}
                data-testid={`studio-machine-row-${m.modelId}`}
                className="grid grid-cols-[1fr_auto] items-center gap-3 border-t border-neutral-200 px-5 py-4 dark:border-neutral-800"
              >
                <div>
                  <span className="text-sm font-semibold">{m.name}</span>
                  {isDefault ? (
                    <span data-testid="studio-machine-default-badge" className="ml-2 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                      Default
                    </span>
                  ) : null}
                  {reason ? (
                    <span className="block text-xs text-neutral-600 dark:text-neutral-400" data-testid={`studio-machine-lock-${m.modelId}`}>{reason}</span>
                  ) : null}
                </div>
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={on}
                    aria-label={`Enable ${m.name}`}
                    disabled={pending || locked}
                    onChange={() => toggle(m.modelId, !on)}
                    data-testid={`studio-machine-switch-${m.modelId}`}
                    className="peer sr-only"
                  />
                  <span aria-hidden="true" className="relative h-6 w-10 shrink-0 rounded-full bg-neutral-500 transition-colors after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-neutral-900 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-neutral-900 peer-focus-visible:ring-offset-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-40 dark:peer-checked:bg-neutral-300 motion-reduce:transition-none motion-reduce:after:transition-none" />
                  <span aria-hidden="true">{locked ? "Locked" : on ? "On" : "Off"}</span>
                </label>
              </div>
            );
          })}
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2 border-t border-neutral-200 bg-neutral-50 p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <output role="status" aria-live="polite" data-testid="studio-machines-status" className={`mr-auto text-sm ${statusTone}`}>
          {statusText}
        </output>
        <button
          type="button"
          data-testid="studio-machines-discard"
          disabled={!dirty || pending}
          onClick={onDiscard}
          className="min-h-[44px] rounded-lg border border-neutral-300 bg-white px-3 text-sm font-semibold disabled:cursor-default disabled:opacity-45 dark:border-neutral-700 dark:bg-neutral-950"
        >
          Discard
        </button>
        <button
          type="button"
          data-testid="studio-machines-save"
          disabled={!dirty || pending}
          onClick={onSave}
          className="min-h-[44px] rounded-lg border border-neutral-900 bg-neutral-900 px-3 text-sm font-semibold text-white disabled:cursor-default disabled:opacity-45 dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Save changes
        </button>
      </div>
    </section>
  );
}
