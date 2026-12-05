"use client";

import { useState, useTransition } from "react";

export type StudioMachineRow = { modelId: string; family: string; name: string; chartable: boolean };
export type StudioMachinesState = { enabled: string[]; defaultModel: string };
export type StudioMachinesResult = { ok: true; state: StudioMachinesState } | { ok: false; error: string };

type Props = {
  models: ReadonlyArray<StudioMachineRow>;
  initial: StudioMachinesState;
  /** Server actions, passed in so this file never imports server code. Each returns the studio's state as the database now holds it. */
  setModel: (modelId: string, enabled: boolean) => Promise<StudioMachinesResult>;
  setDefault: (modelId: string) => Promise<StudioMachinesResult>;
};

/**
 * The owner's machine switches: one switch per model, grouped by maker, and one default chosen from the models that are on. Each change is
 * saved on its own and the form then shows what the database holds. The database refuses to switch off the default, so the default's switch
 * is disabled with the reason beside it.
 */
export function StudioMachinesForm({ models, initial, setModel, setDefault }: Props) {
  const [state, setState] = useState<StudioMachinesState>(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // THE SERVER'S STATE WINS WHEN IT CHANGES (registering a unit can switch its model on), without remounting: a remount on every saved change
  // wiped the confirmation the owner had just been shown.
  const initialSig = `${initial.enabled.join(",")}|${initial.defaultModel}`;
  const [seenSig, setSeenSig] = useState(initialSig);
  if (seenSig !== initialSig) {
    setSeenSig(initialSig);
    setState(initial);
  }
  const [pending, startTransition] = useTransition();

  function run(p: () => Promise<StudioMachinesResult>, okText: string) {
    setMessage(null);
    startTransition(async () => {
      const res = await p();
      if (res.ok) {
        setState(res.state);
        setMessage({ ok: true, text: okText });
      } else {
        setMessage({ ok: false, text: res.error });
      }
    });
  }

  const families = [...new Set(models.map((m) => m.family))];
  const enabledModels = models.filter((m) => state.enabled.includes(m.modelId));

  return (
    <div className="space-y-5" data-testid="studio-machines">
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        Turn on the machines your studio uses. Treatments already charted keep the machine they were charted with.
      </p>
      {families.map((family) => (
        <div key={family}>
          <h4 className="text-sm font-semibold">{family}</h4>
          <ul className="mt-2 divide-y divide-neutral-200 rounded-md border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
            {models.filter((m) => m.family === family).map((m) => {
              const on = state.enabled.includes(m.modelId);
              const isDefault = state.defaultModel === m.modelId;
              const note = !m.chartable && !on ? "Not available yet" : isDefault ? "Default machine" : null;
              return (
                <li key={m.modelId}>
                  <label className="flex min-h-[44px] items-center justify-between gap-3 px-3 py-2">
                    <span>
                      <span className="block text-sm font-medium">{m.name}</span>
                      {note ? <span className="block text-xs text-neutral-600 dark:text-neutral-400" data-testid={`studio-machine-note-${m.modelId}`}>{note}</span> : null}
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={on}
                      // The default cannot be switched off (choose another default first), and a model nothing can chart yet cannot be switched on.
                      disabled={pending || (on && isDefault) || (!on && !m.chartable)}
                      onChange={() => run(() => setModel(m.modelId, !on), `${m.name} turned ${on ? "off" : "on"}.`)}
                      data-testid={`studio-machine-switch-${m.modelId}`}
                      className="peer sr-only"
                    />
                    <span aria-hidden="true" className="relative h-6 w-10 shrink-0 rounded-full bg-neutral-200 transition-colors after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-neutral-900 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-neutral-900 peer-focus-visible:ring-offset-2 peer-disabled:opacity-40 dark:bg-neutral-700 dark:peer-checked:bg-neutral-400 motion-reduce:transition-none motion-reduce:after:transition-none" />
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div>
        <label htmlFor="studio-machine-default" className="text-sm font-semibold">Default machine</label>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">Selected for each new treatment area. To turn the default off, choose another default first.</p>
        <select
          id="studio-machine-default"
          data-testid="studio-machine-default"
          disabled={pending}
          value={state.defaultModel}
          onChange={(e) => {
            const next = e.target.value;
            run(() => setDefault(next), "Default machine saved.");
          }}
          className="mt-2 min-h-[44px] w-full max-w-sm rounded-md border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          {enabledModels.map((m) => (
            <option key={m.modelId} value={m.modelId}>{m.name}</option>
          ))}
        </select>
      </div>
      <p role="status" aria-live="polite" data-testid="studio-machines-message" className={message ? (message.ok ? "text-sm text-green-700 dark:text-green-400" : "text-sm text-red-700 dark:text-red-400") : "sr-only"}>
        {message?.text ?? ""}
      </p>
    </div>
  );
}
