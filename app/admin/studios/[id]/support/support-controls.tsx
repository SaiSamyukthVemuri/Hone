"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { PART_KEYS, REASON_MAX, SUPPORT_LENGTHS, SUPPORT_PARTS, type SupportLength, type SupportPart } from "@/lib/support-access/support";
import { requestSupportAction, stopSupportAction } from "./actions";

const LOST = "No answer from Hone. Reload the page to see what happened.";

export function SupportRequestForm({ studioId }: { studioId: string }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [parts, setParts] = useState<SupportPart[]>([]);
  const [minutes, setMinutes] = useState<SupportLength>(30);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = () => start(async () => {
    setError(null);
    const result = await requestSupportAction({ studioId, reason, parts, minutes }).catch(() => ({ ok: false as const, error: LOST }));
    if (!result.ok) return setError(result.error);
    router.refresh();
  });
  return (
    <form className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-4 text-sm" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <label className="flex flex-col gap-1.5 font-medium">
        Why
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={REASON_MAX} aria-describedby="support-why" className={fieldControlClass()} />
        <span id="support-why" className="text-xs font-normal text-fg-muted">The owner reads this. Write no client names or health details.</span>
      </label>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 font-medium">What you need to see</legend>
        {PART_KEYS.map((part) => (
          <label key={part} className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
            <input type="checkbox" checked={parts.includes(part)} onChange={(event) => setParts(event.target.checked ? [...parts, part] : parts.filter((other) => other !== part))} className="mt-0.5 size-4 shrink-0" />
            <span><span className="block">{SUPPORT_PARTS[part].label}</span><span className="block text-xs text-fg-muted">{SUPPORT_PARTS[part].shows}</span></span>
          </label>
        ))}
      </fieldset>
      <label className="flex flex-col gap-1.5 font-medium">
        For how long
        <select value={minutes} onChange={(event) => setMinutes(Number(event.target.value) as SupportLength)} className={fieldControlClass({ fullWidth: false, className: "w-full sm:w-48" })}>
          {Object.entries(SUPPORT_LENGTHS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <span className="text-xs font-normal text-fg-muted">Counted from the moment the owner allows it.</span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" pending={pending}>Ask the owner</Button>
        <span className="text-fg-muted">The owner sees it in Hone. No email is sent.</span>
      </div>
      {error ? <p role="alert" className="text-danger-fg">{error}</p> : null}
    </form>
  );
}

export function StopSupport({ studioId, sessionId, label }: { studioId: string; sessionId: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <Button pending={pending} onClick={() => start(async () => {
        const result = await stopSupportAction(studioId, sessionId).catch(() => ({ ok: false as const, error: LOST }));
        setError(result.ok ? null : result.error);
        router.refresh();
      })}>{label}</Button>
      {error ? <p role="alert" className="basis-full text-danger-fg">{error}</p> : null}
    </>
  );
}
