import { SOUND_EVENTS, SOUND_EVENT_IDS, SOUND_IDS, type SoundEvent, type SoundId } from "./registry";

export type EventSound = { on: boolean; sound: SoundId };
export type SoundPreferences = { on: boolean; volume: number; quietInTreatment: boolean; events: Record<SoundEvent, EventSound> };

export const SOUNDS_KEY = "sounds";
export const DEFAULT_VOLUME = 35;

export function defaultSoundPreferences(): SoundPreferences {
  const events = Object.fromEntries(SOUND_EVENT_IDS.map((id) => [id, { on: true, sound: SOUND_EVENTS[id].sound }]));
  return { on: false, volume: DEFAULT_VOLUME, quietInTreatment: true, events: events as Record<SoundEvent, EventSound> };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
const own = (value: unknown, key: string): unknown => { const r = record(value); return Object.hasOwn(r, key) ? r[key] : undefined; };
const isVolume = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;
const isSound = (v: unknown): v is SoundId => (SOUND_IDS as readonly unknown[]).includes(v);

// Constraint: this travels in the sign-in token, so only choices that differ from the defaults are saved.
export type SavedSounds = { on?: true; volume?: number; quiet?: false; off?: SoundEvent[]; pick?: Partial<Record<SoundEvent, SoundId>> };

export function parseSoundPreferences(value: unknown): SoundPreferences | null {
  const { on, volume, quietInTreatment } = record(value);
  if (typeof on !== "boolean" || !isVolume(volume)) return null;
  const out = { ...defaultSoundPreferences(), on, volume, quietInTreatment: quietInTreatment !== false };
  for (const id of SOUND_EVENT_IDS) {
    const e = record(own(record(value).events, id));
    if (typeof e.on !== "boolean" || !isSound(e.sound)) return null;
    out.events[id] = { on: e.on, sound: e.sound };
  }
  return out;
}

export function compactSoundPreferences(p: SoundPreferences): SavedSounds {
  const off = SOUND_EVENT_IDS.filter((id) => !p.events[id].on);
  const picked = SOUND_EVENT_IDS.filter((id) => p.events[id].sound !== SOUND_EVENTS[id].sound);
  return {
    ...(p.on ? { on: true as const } : {}),
    ...(p.volume !== DEFAULT_VOLUME ? { volume: p.volume } : {}),
    ...(p.quietInTreatment ? {} : { quiet: false as const }),
    ...(off.length ? { off } : {}),
    ...(picked.length ? { pick: Object.fromEntries(picked.map((id) => [id, p.events[id].sound])) } : {}),
  };
}

export function readSoundPreferences(metadata: unknown, studioId: string): SoundPreferences {
  const saved = record(own(own(metadata, SOUNDS_KEY), studioId));
  const out = defaultSoundPreferences();
  out.on = saved.on === true;
  if (isVolume(saved.volume)) out.volume = saved.volume;
  out.quietInTreatment = saved.quiet !== false;
  const off = Array.isArray(saved.off) ? saved.off : [];
  for (const id of SOUND_EVENT_IDS) {
    if (off.includes(id)) out.events[id].on = false;
    const pick = own(saved.pick, id);
    if (isSound(pick)) out.events[id].sound = pick;
  }
  return out;
}

export function withSoundPreferences(metadata: unknown, studioId: string, p: SoundPreferences): Record<typeof SOUNDS_KEY, Record<string, unknown>> {
  const studios = Object.entries(record(own(metadata, SOUNDS_KEY))).filter(([id]) => id !== studioId && id !== "__proto__");
  const compact = compactSoundPreferences(p);
  return { [SOUNDS_KEY]: Object.fromEntries(Object.keys(compact).length ? [...studios, [studioId, compact]] : studios) };
}
