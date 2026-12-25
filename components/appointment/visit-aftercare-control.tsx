"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setVisitAftercareAction } from "@/app/(app)/calendar/actions";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { AFTERCARE_TEXT_MAX, type VisitAftercareView } from "@/lib/postcare/visit-aftercare";

const SOURCE: Record<VisitAftercareView["source"], string> = {
  visit: "Uses text written for this visit.",
  service: "Uses this service's aftercare.",
  studio: "Uses your studio aftercare.",
  none: "No aftercare text yet.",
};

export function visitAftercareSummary(view: VisitAftercareView, completed = false): string {
  if (view.skipped) return "Automatic send skipped for this visit. You can still send it yourself.";
  if (completed) return `Not sent yet. ${SOURCE[view.source]}`;
  return `${view.autoSend ? "Sends automatically when completed." : "Sends only when you send it."} ${SOURCE[view.source]}`;
}

export function VisitAftercareControl({ appointmentId, view, completed = false }: { appointmentId: string; view: VisitAftercareView; completed?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(view.aftercareText ?? "");
  const [error, setError] = useState<string | null>(null);

  const save = (next: { text: string | null; skip: boolean }) =>
    start(async () => {
      setError(null);
      const r = await setVisitAftercareAction({ appointmentId, ...next });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setEditing(false);
      router.refresh();
    });

  return (
    <div data-testid="visit-aftercare" className="flex flex-col gap-2 rounded-md border border-line p-3">
      <p className="text-sm font-medium text-fg">This visit</p>
      <p className="text-xs text-fg-muted">{visitAftercareSummary(view, completed)}</p>
      {editing ? (
        <>
          <label htmlFor={`visit-aftercare-${appointmentId}`} className="sr-only">Aftercare for this visit</label>
          <textarea
            id={`visit-aftercare-${appointmentId}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            maxLength={AFTERCARE_TEXT_MAX}
            className={fieldControlClass()}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={pending || text.trim().length === 0} onClick={() => save({ text, skip: false })}>
              Save for this visit
            </Button>
            <Button size="sm" variant="quiet" disabled={pending} onClick={() => { setEditing(false); setText(view.aftercareText ?? ""); setError(null); }}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => { setText(view.aftercareText ?? ""); setEditing(true); }}>
            {view.visitText ? "Edit this visit's text" : "Edit for this visit"}
          </Button>
          {view.visitText && (
            <Button size="sm" variant="quiet" disabled={pending} onClick={() => save({ text: null, skip: false })}>
              Use the usual aftercare
            </Button>
          )}
          {view.skipped ? (
            <Button size="sm" variant="quiet" disabled={pending} onClick={() => save({ text: null, skip: false })}>
              Send automatically again
            </Button>
          ) : (
            view.autoSend && (
              <Button size="sm" variant="quiet" disabled={pending} onClick={() => save({ text: null, skip: true })}>
                Skip automatic send
              </Button>
            )
          )}
        </div>
      )}
      {!editing && view.visitText && view.autoSend && !view.skipped && (
        <p className="text-xs text-fg-muted">Skipping also removes the text written for this visit.</p>
      )}
      {error && <p role="alert" className="text-xs text-danger-fg">{error}</p>}
    </div>
  );
}
