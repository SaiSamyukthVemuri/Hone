"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useUnsavedChangesGuard } from "./unsaved-changes";

export function baselineAfterArrival(opts: {
  awaiting: boolean;
  refused: boolean;
  before: string | null;
}): string | null {
  if (!opts.awaiting) return null;
  return opts.refused ? opts.before : null;
}

function snapshot(form: HTMLFormElement): string {
  const entries: string[] = [];
  new FormData(form).forEach((value, key) => {
    if (typeof value === "string") entries.push(`${key}=${value}`);
  });
  return entries.join("\u0000");
}

export function FormDirtyGuard({ name, token }: { name: string; token: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const baseline = useRef<string | null>(null);
  const previous = useRef<string | null>(null);
  const awaiting = useRef(false);
  const [dirty, setDirty] = useState(false);
  const search = useSearchParams();
  const hasError = search?.has("error") ?? false;
  useUnsavedChangesGuard(name, dirty);

  useEffect(() => {
    const form = marker.current?.closest("form");
    if (!form) return;
    baseline.current = snapshot(form);
    const check = () => setDirty(snapshot(form) !== baseline.current);
    const onSubmit = () => {
      previous.current = baseline.current;
      baseline.current = snapshot(form);
      awaiting.current = true;
      setDirty(false);
    };
    const onReset = () => {
      setTimeout(() => {
        baseline.current = snapshot(form);
        previous.current = null;
        awaiting.current = false;
        setDirty(false);
      }, 0);
    };
    form.addEventListener("input", check);
    form.addEventListener("change", check);
    form.addEventListener("submit", onSubmit);
    form.addEventListener("reset", onReset);
    return () => {
      form.removeEventListener("input", check);
      form.removeEventListener("change", check);
      form.removeEventListener("submit", onSubmit);
      form.removeEventListener("reset", onReset);
    };
  }, []);

  useEffect(() => {
    if (!awaiting.current) return;
    const form = marker.current?.closest("form");
    if (!form) return;
    const next = baselineAfterArrival({
      awaiting: true,
      refused: hasError,
      before: previous.current,
    });
    awaiting.current = false;
    previous.current = null;
    if (next !== null) baseline.current = next;
    setDirty(snapshot(form) !== baseline.current);
  }, [token, hasError]);

  return <span ref={marker} hidden />;
}
