"use client";

import { useRef, useState } from "react";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { useSounds } from "@/components/sounds/sounds-provider";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { fieldControlClass } from "@/components/ui/field";
import { Switch, SwitchRow } from "@/components/ui/switch";
import { previewSound } from "@/lib/sounds/player";
import type { SoundPreferences } from "@/lib/sounds/preferences";
import { SOUNDS, SOUND_EVENTS, SOUND_IDS, type SoundEvent, type SoundId } from "@/lib/sounds/registry";

export function SoundsForm({ events }: { events: readonly SoundEvent[] }) {
  const sounds = useSounds();
  const feedback = useSaveFeedback();
  const [dragged, setDragged] = useState<number | null>(null);
  const [silent, setSilent] = useState(false);
  const latest = useRef(0);
  if (!sounds) return null;
  const p = sounds.preferences;
  const volume = dragged ?? p.volume;
  const groups = [...new Set(events.map((id) => SOUND_EVENTS[id].group))];
  const changed = events.some((id) => p.events[id].sound !== SOUND_EVENTS[id].sound);

  async function save(next: SoundPreferences) {
    const turn = ++latest.current;
    feedback.saving();
    const ok = await sounds!.save(next);
    if (turn !== latest.current) return;
    if (ok) feedback.saved();
    else feedback.failed("Your sound settings were not saved. Try again.");
  }
  async function preview(sound: SoundId, at = volume) {
    setSilent(!(await previewSound(sound, at)) && at > 0);
  }
  function setEvent(id: SoundEvent, change: Partial<SoundPreferences["events"][SoundEvent]>) {
    void save({ ...p, events: { ...p.events, [id]: { ...p.events[id], ...change } } });
  }
  function commitVolume(withPreview: boolean) {
    if (dragged === null) return;
    setDragged(null);
    if (dragged !== p.volume) void save({ ...p, volume: dragged });
    if (withPreview) void preview("pop", dragged);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div>
        <SwitchRow label="Play sounds" description="Sounds play while Hone is open on your screen, after your first tap or click." checked={p.on} onChange={(e) => void save({ ...p, on: e.target.checked })} />
        <label className="flex min-h-[44px] items-center gap-4 text-sm font-medium text-fg">
          Volume
          <input type="range" min={0} max={100} step={5} value={volume} aria-valuetext={`${volume}%`} className={cx("h-11 min-w-0 flex-1 accent-accent", FOCUS_RING)}
            onChange={(e) => setDragged(Number(e.target.value))} onPointerUp={() => commitVolume(true)} onKeyUp={() => commitVolume(true)} onBlur={() => commitVolume(false)} />
          <span className="w-11 text-right font-normal tabular-nums">{volume}%</span>
        </label>
        <div className="min-h-5">{silent ? <p role="alert" className="text-sm text-danger-fg">Your browser could not play this sound.</p> : <SaveStatus state={feedback.state} />}</div>
      </div>
      {groups.map((group) => (
        <section key={group} aria-labelledby={`sounds-${group}`}>
          <h3 id={`sounds-${group}`} className="border-b border-line pb-2 text-sm font-semibold text-fg">{group}</h3>
          <ul>
            {events.filter((id) => SOUND_EVENTS[id].group === group).map((id) => {
              const { label } = SOUND_EVENTS[id];
              const { on, sound } = p.events[id];
              return (
                <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-1 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                  <span className="text-sm text-fg">{label}</span>
                  <span className="order-3 col-span-2 flex items-center gap-1 sm:order-none sm:col-span-1">
                    <select aria-label={`Sound for ${label}`} value={sound} className={fieldControlClass({ fullWidth: false, className: "w-40" })} onChange={(e) => setEvent(id, { sound: e.target.value as SoundId })}>
                      {SOUND_IDS.map((s) => <option key={s} value={s}>{SOUNDS[s].name}</option>)}
                    </select>
                    <button type="button" aria-label={`Play ${SOUNDS[sound].name}`} onClick={() => void preview(sound)} className={cx("flex size-11 items-center justify-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg", FOCUS_RING)}>
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="size-4"><path d="M8 5.5v13l11-6.5z" /></svg>
                    </button>
                  </span>
                  <Switch aria-label={label} checked={on} onChange={(e) => setEvent(id, { on: e.target.checked })} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <section aria-labelledby="sounds-Treatment">
        <h3 id="sounds-Treatment" className="border-b border-line pb-2 text-sm font-semibold text-fg">Treatment</h3>
        <SwitchRow label="Mute notifications during treatment" description="From starting a session until you finish the chart or the visit is over." checked={p.quietInTreatment} onChange={(e) => void save({ ...p, quietInTreatment: e.target.checked })} />
      </section>
      {changed ? (
        <div><Button onClick={() => void save({ ...p, events: Object.fromEntries(Object.entries(p.events).map(([id, e]) => [id, { ...e, sound: SOUND_EVENTS[id as SoundEvent].sound }])) as SoundPreferences["events"] })}>Restore recommended sounds</Button></div>
      ) : null}
    </div>
  );
}
