import { SOUNDS, type SoundId } from "./registry";

let context: AudioContext | null = null;
let playing: AudioBufferSourceNode | null = null;
let latest = 0;
const loaded = new Map<SoundId, Promise<AudioBuffer>>();

function audio(): AudioContext | null {
  if (context || typeof AudioContext === "undefined") return context;
  try { context = new AudioContext(); } catch { context = null; }
  return context;
}

function load(ctx: AudioContext, id: SoundId): Promise<AudioBuffer> {
  const known = loaded.get(id);
  if (known) return known;
  const next = fetch(SOUNDS[id].src).then((r) => {
    if (!r.ok) throw new Error("sound unavailable");
    return r.arrayBuffer();
  }).then((bytes) => ctx.decodeAudioData(bytes));
  loaded.set(id, next);
  next.catch(() => loaded.delete(id));
  return next;
}

// Constraint: browsers start audio only from a press, so call this from one.
export async function readyFromPress(): Promise<boolean> {
  const ctx = audio();
  if (!ctx) return false;
  try { if (ctx.state !== "running") await ctx.resume(); } catch { return false; }
  return ctx.state === "running";
}

export const canPlay = (): boolean => context?.state === "running";

export function stopSound(): void {
  latest++;
  try { playing?.stop(); } catch { playing = null; }
  playing = null;
}

// Constraint: iPhone and iPad ignore the volume of an audio element, so the volume is a gain node.
export async function playSound(id: SoundId, volume: number): Promise<boolean> {
  const ctx = context;
  if (!ctx || ctx.state !== "running" || volume <= 0) return false;
  const ticket = ++latest;
  try {
    const buffer = await load(ctx, id);
    if (ticket !== latest || ctx.state !== "running" || document.visibilityState === "hidden") return false;
    try { playing?.stop(); } catch { playing = null; }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = Math.min(100, volume) / 100;
    source.buffer = buffer;
    source.connect(gain).connect(ctx.destination);
    source.onended = () => { source.disconnect(); gain.disconnect(); if (playing === source) playing = null; };
    source.start();
    playing = source;
    return true;
  } catch {
    return false;
  }
}

export async function previewSound(id: SoundId, volume: number): Promise<boolean> {
  return (await readyFromPress()) && playSound(id, volume);
}
