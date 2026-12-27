"use client";

import { broadcastSaved, closeTabChannel, openTabChannel } from "@/lib/notifications/tab-channel";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { askTreating } from "@/lib/sounds/ask-treating";
import { onCheckoutComplete } from "@/lib/sounds/checkout";
import { claimForSound } from "@/lib/sounds/claim";
import { soundForNotifications } from "@/lib/sounds/choose";
import { onFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { canPlay, playSound, readyFromPress, stopSound } from "@/lib/sounds/player";
import { parseSoundPreferences, type SoundPreferences } from "@/lib/sounds/preferences";

type Save = (viewer: string, preferences: SoundPreferences) => Promise<{ ok: boolean }>;
export type Sounds = {
  preferences: SoundPreferences;
  save: (next: SoundPreferences) => Promise<boolean>;
};

const SoundsContext = createContext<Sounds | null>(null);
export const useSounds = (): Sounds | null => useContext(SoundsContext);

export function SoundsProvider({ viewer, initial, saveAction, children }: { viewer: string; initial: SoundPreferences; saveAction: Save; children: ReactNode }) {
  const [preferences, setPreferences] = useState(initial);
  const now = useRef(preferences);
  now.current = preferences;
  const channel = useRef<BroadcastChannel | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const show = useCallback((next: SoundPreferences) => {
    now.current = next;
    setPreferences(next);
    if (!next.on) stopSound();
  }, []);

  useEffect(() => {
    const tabs = openTabChannel(`hone:sounds:${viewer}`);
    channel.current = tabs;
    if (tabs) tabs.onmessage = (event: MessageEvent<unknown>) => { const next = parseSoundPreferences(event.data); if (next) show(next); };
    let open = true;
    const off = onFreshNotifications((fresh) => {
      // Constraint: a tab nobody has pressed yet is silent, so it must not claim the sound from one that can play.
      if (fresh.viewer !== viewer || !canPlay()) return;
      void claimForSound(fresh.notifications.map((n) => n.id)).then(async (won) => {
        const chosen = () => soundForNotifications(now.current, fresh.notifications.filter((n) => won.includes(n.id)).map((n) => n.type));
        if (!chosen()) return;
        if (now.current.quietInTreatment && (await askTreating()) && now.current.quietInTreatment) return;
        // Constraint: the person may have muted or left while the answer was on its way.
        const sound = open ? chosen() : null;
        if (sound) void playSound(sound, now.current.volume);
      }).catch(() => undefined);
    });
    const offCheckout = onCheckoutComplete(() => {
      const { on, volume, events } = now.current;
      if (on && events.checkout_complete.on) void playSound(events.checkout_complete.sound, volume);
    });
    return () => {
      open = false;
      off();
      offCheckout();
      closeTabChannel(tabs);
      channel.current = null;
      stopSound();
    };
  }, [viewer, show]);

  useEffect(() => {
    if (!preferences.on) return;
    const ready = () => void readyFromPress();
    document.addEventListener("pointerup", ready, { passive: true });
    document.addEventListener("keydown", ready);
    return () => {
      document.removeEventListener("pointerup", ready);
      document.removeEventListener("keydown", ready);
    };
  }, [preferences.on]);

  const save = useCallback((next: SoundPreferences) => {
    show(next);
    if (next.on) void readyFromPress();
    const saved = queue.current.then(async () => {
      try {
        const { ok } = await saveAction(viewer, next);
        if (ok) broadcastSaved(channel.current, next);
        return ok === true;
      } catch {
        return false;
      }
    });
    queue.current = saved;
    return saved;
  }, [saveAction, show, viewer]);

  const value = useMemo<Sounds>(() => ({ preferences, save }), [preferences, save]);
  return <SoundsContext.Provider value={value}>{children}</SoundsContext.Provider>;
}
