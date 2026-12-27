"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";
import type { SettingGroupDraft } from "@/lib/machines/setting-groups";
import { blankDraft, checkedReadings, screenRequest, transcriptionPrompt, type ScreenRow } from "@/lib/treatment-review/capture-readings";

async function machineImage(file: File, canvas: HTMLCanvasElement, signal: AbortSignal) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || !file.size || file.size > 8_000_000) {
    throw new Error("image");
  }
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 24_000_000) throw new Error("size");
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("image")), "image/png"));
  } finally {
    bitmap.close();
  }
}

type Props = {
  profile: MachineProfile;
  mode: MachineMode;
  groups: SettingGroupDraft[];
  editDraft: (change: (prev: SettingGroupDraft[]) => SettingGroupDraft[]) => void;
};

export function ScreenTranscription({ profile, mode, groups, editDraft }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "reading" | "failed" | ScreenRow[]>("idle");
  const [verified, setVerified] = useState<string[]>([]);
  useEffect(() => () => active.current?.abort(), []);

  function reset() {
    active.current?.abort();
    if (canvas.current) canvas.current.width = 0;
    setVerified([]);
    setState("idle");
  }

  async function inspect(file: File) {
    reset();
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    setState("reading");
    try {
      const image = await machineImage(file, canvas.current!, signal);
      const { localJson } = await import("@/lib/treatment-review/local-ai");
      signal.throwIfAborted();
      const output = await localJson(transcriptionPrompt, screenRequest(profile, mode), signal, image);
      signal.throwIfAborted();
      const rows = checkedReadings(profile, mode, output);
      if (!rows) throw new Error("readings");
      setState(rows);
    } catch {
      if (!signal.aborted) {
        reset();
        setState("failed");
      }
    }
  }

  function apply() {
    if (!Array.isArray(state) || !state.every(row => verified.includes(row.key))) return;
    const values = Object.fromEntries(state.map(row => [row.key, row.value]));
    editDraft(prev => prev === groups && blankDraft(prev) ? [{ ...prev[0], values }] : prev);
    reset();
  }

  return <div className="col-span-full flex min-w-0 flex-col gap-2 text-sm">
    <label className="flex flex-col gap-1">
      Read machine screen with on-device AI
      <span className="text-xs text-neutral-500">Use a screen-only photo without client details. JPEG, PNG or WebP up to 8 MB.</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" className="w-full min-w-0"
        aria-label="Machine screen photo" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void inspect(file);
        }}/>
    </label>
    <canvas ref={canvas} hidden={!Array.isArray(state)} aria-label="Selected machine screen" className="max-w-full"/>
    {state === "reading" && <p role="status">Reading the screen on this device…</p>}
    {state === "failed" && <p role="status">Couldn’t read the screen. Enter settings manually or try a clearer photo on a device with local AI.</p>}
    {Array.isArray(state) && <>
      <p>Verify {profile.model} · {mode.nativeLabel} and check every value against the screen. If anything differs, discard and enter it manually.</p>
      {state.map(row => <label key={row.key} className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={verified.includes(row.key)}
          onChange={e => setVerified(e.target.checked ? [...verified, row.key] : verified.filter(k => k !== row.key))}/>
        {row.label} · {row.value} {row.unit}
      </label>)}
      <Button type="button" disabled={verified.length !== state.length} onClick={apply}>Fill draft settings</Button>
    </>}
    {(state === "reading" || Array.isArray(state)) &&
      <Button type="button" variant="quiet" onClick={reset}>Discard photo</Button>}
  </div>;
}
