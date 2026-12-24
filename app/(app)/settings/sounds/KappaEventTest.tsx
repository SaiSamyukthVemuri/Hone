"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { emitCheckoutComplete } from "@/lib/sounds/checkout";
import { SOUND_EVENTS, type SoundEvent } from "@/lib/sounds/registry";
import { sendTestNotificationAction } from "./kappa-event-actions";

export function KappaEventTest({ events }: { events: readonly SoundEvent[] }) {
  const [sending, setSending] = useState<SoundEvent | null>(null);
  const [failed, setFailed] = useState(false);

  async function send(id: SoundEvent) {
    setFailed(false);
    if (id === "checkout_complete") return emitCheckoutComplete();
    setSending(id);
    const ok = await sendTestNotificationAction(id).then((r) => r.ok, () => false);
    setSending(null);
    setFailed(!ok);
    // The live bell already checks for news when a tab regains focus.
    if (ok) window.dispatchEvent(new Event("focus"));
  }

  return (
    <section aria-labelledby="kappa-events" className="flex max-w-2xl flex-col gap-3 border-t border-line pt-6">
      <div>
        <h3 id="kappa-events" className="text-sm font-semibold text-fg">Test an event</h3>
        <p className="text-sm text-fg-muted">Test site only. Nothing is booked, charged or sent.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {events.map((id) => <Button key={id} size="sm" pending={sending === id} onClick={() => void send(id)}>{SOUND_EVENTS[id].label}</Button>)}
      </div>
      {failed ? <p role="alert" className="text-sm text-danger-fg">The test was not sent. Try again.</p> : null}
    </section>
  );
}
