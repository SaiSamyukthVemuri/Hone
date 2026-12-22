"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Explain } from "@/components/ui/explain";
import { Panel } from "@/components/ui/panel";
import { SuccessCheck } from "@/components/ui/success-check";
import { SwitchRow } from "@/components/ui/switch";
import { setStudioManagedAppointmentsAction } from "./actions";

export function StudioManagedAppointmentsControl({ initial, available }: { initial: boolean; available: boolean }) {
  const [enabled, setEnabled] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const router = useRouter();

  function toggle() {
    const next = !enabled;
    setError(null);
    setSaved(false);
    const data = new FormData();
    data.set("studio_managed_appointments", String(next));
    startTransition(async () => {
      try {
        const result = await setStudioManagedAppointmentsAction(data);
        if (!result.ok) { setError(result.error); return; }
        setEnabled(next);
        setSaved(true);
        router.refresh();
      } catch {
        setError("Could not confirm appointment management. Reload this page to check the current setting before trying again.");
      }
    });
  }

  return <Panel title="Who manages appointments" headingLevel={3}>
    <SwitchRow
      label="Studio-managed appointments"
      description="When on, clients cannot use the portal, book online, reschedule or cancel themselves, including through existing invitation links."
      checked={enabled}
      pending={pending}
      disabled={!available}
      onChange={toggle}
    />
    {!available && <p role="status" className="text-sm text-fg-muted">This control is not available yet. Your studio’s current booking settings remain in effect.</p>}
    <div aria-live="polite" className="text-sm">
      {error && <p role="alert" className="text-danger-fg">{error}</p>}
      {saved && <p className="flex items-start gap-1.5"><SuccessCheck className="mt-0.5" /><span>Saved. {enabled ? "Clients must contact your studio to book or change appointments." : "Your saved client self-service settings apply again."}</span></p>}
    </div>
    <Explain summary="What stays the same">
      <p>You and your staff manage appointments in Hone. Existing appointments and records stay unchanged.</p>
      <p className="mt-2">Confirmations, reminders, receipts and standalone intake links keep working. Portal messages are unavailable. Turning this off restores the saved self-service and new-client admission preferences.</p>
    </Explain>
  </Panel>;
}
