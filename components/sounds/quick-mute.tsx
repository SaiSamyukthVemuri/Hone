"use client";

import { useState } from "react";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { useSounds } from "./sounds-provider";

export function QuickMute() {
  const sounds = useSounds();
  const [failed, setFailed] = useState(false);
  if (!sounds) return null;
  const { preferences, save } = sounds;
  const label = preferences.on ? "Mute sounds" : "Enable sounds";
  async function toggle() {
    setFailed(false);
    setFailed(!(await save({ ...preferences, on: !preferences.on })));
  }
  return (
    <>
      <button type="button" aria-label={label} title={label} onClick={() => void toggle()}
        className={cx("flex size-11 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg", FOCUS_RING)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
          <path d="M11 5 6 9H3v6h3l5 4z" />
          {preferences.on ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" /> : <path d="m16 9.5 5 5m0-5-5 5" />}
        </svg>
      </button>
      {failed ? <p role="alert" className="order-last basis-full pb-1 text-xs text-danger-fg">Sound choice not saved. Try again.</p> : null}
    </>
  );
}
