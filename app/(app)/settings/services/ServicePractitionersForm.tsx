"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

// HON-48 A1. Which of the studio's active practitioners offer this service. The
// owner stays on every service (online bookings are assigned to the owner), so
// their box is fixed on and submitted through a hidden field.
//
// Unsaved choices register with the Settings unsaved-changes guard (Codex P2 on
// #1961), so a reload or navigation asks first, as the service-details editor
// does. The baseline is what was last saved: a successful save moves it, a
// refused one does not, and "Discard changes" puts the boxes back to it.

export type ServicePractitionerOption = { id: string; name: string; owner: boolean };

export function ServicePractitionersForm({ action, serviceId, serviceName, practitioners, eligibleIds }: {
  action: (formData: FormData) => Promise<ActionResult>;
  serviceId: string;
  serviceName: string;
  practitioners: ServicePractitionerOption[];
  eligibleIds: string[];
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const initial = () => new Set(practitioners.filter((p) => !p.owner && eligibleIds.includes(p.id)).map((p) => p.id));
  const [saved, setSaved] = useState<Set<string>>(initial);
  const [checked, setChecked] = useState<Set<string>>(initial);
  const dirty = checked.size !== saved.size || [...checked].some((id) => !saved.has(id));
  useUnsavedChangesGuard(`service-practitioners-${serviceId}`, dirty);
  return (
    <form
      aria-label={`Practitioners for ${serviceName}`}
      // The server action stays attached directly, so without JS the browser's own post still reaches it.
      action={action as unknown as (formData: FormData) => Promise<void>}
      className="border-t border-line p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        setPending(true);
        setMessage(null);
        try {
          const submitted = new Set(checked);
          const result = await action(new FormData(event.currentTarget));
          if (isActionFailure(result)) setMessage({ kind: "error", text: result.error });
          else {
            setSaved(submitted);
            setMessage({ kind: "ok", text: `Saved who offers ${serviceName}.` });
          }
        } catch (err) {
          setMessage({ kind: "error", text: actionFailureMessage(err, "Could not save who offers this service. Check your connection and try again.") });
        } finally {
          submitting.current = false;
          setPending(false);
        }
      }}
    >
      <input type="hidden" name="service_id" value={serviceId} />
      <fieldset disabled={pending} className="min-w-0 space-y-2">
        <legend><SectionLabel as="h4">Practitioners who offer this service</SectionLabel></legend>
        <ul className="space-y-1">
          {practitioners.map((p) => (
            <li key={p.id}>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  name="practitioner_id"
                  value={p.id}
                  checked={p.owner || checked.has(p.id)}
                  onChange={(event) => {
                    const on = event.currentTarget.checked;
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(p.id); else next.delete(p.id);
                      return next;
                    });
                  }}
                  disabled={p.owner}
                  className="size-4"
                />
                <span className="[overflow-wrap:anywhere]">{p.name}</span>
                {p.owner && <span className="text-xs text-fg-muted">Owner, offers every service</span>}
              </label>
              {p.owner && <input type="hidden" name="practitioner_id" value={p.id} />}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" pending={pending} busyLabel="Saving…">Save practitioners</Button>
          <Button type="button" size="sm" variant="quiet" disabled={!dirty} onClick={() => {
            setChecked(new Set(saved));
            setMessage({ kind: "ok", text: "Practitioner changes discarded." });
          }}>Discard changes</Button>
        </div>
      </fieldset>
      {message?.kind === "error"
        ? <p role="alert" className="mt-2 text-sm text-danger-solid">{message.text}</p>
        : <p role="status" className="mt-2 text-sm text-fg-muted empty:hidden">{message?.text ?? ""}</p>}
    </form>
  );
}
