"use client";

import { useActionState, useCallback, useState } from "react";
import { OverInviteConfirm } from "@/components/waitlist/over-invite-confirm";
import { RecipientChooser } from "@/components/waitlist/recipient-chooser";
import { buildOverInvitePreview, buildScopeSummary } from "@/lib/waitlist/over-invite-preview";
import type { Candidate } from "@/lib/waitlist/recipient-chooser";
import type { OverInviteResult } from "@/lib/waitlist/over-invite-result";

export function OverInviteForm({
  action,
  candidates,
  fit,
  active,
  expiringSoon,
  batchKey,
  scope,
  serviceName,
}: {
  action: (prev: OverInviteResult, formData: FormData) => Promise<OverInviteResult>;
  candidates: readonly Candidate[];
  fit: number;
  active: number;
  expiringSoon: number;
  batchKey: string;
  scope: { serviceId: string; windowDays: number; allowedWeekdays: readonly number[] | null };
  serviceName: string;
}) {
  const [result, formAction] = useActionState(action, { state: "idle" } as OverInviteResult);
  const [chosen, setChosen] = useState(0);
  const [reconfirmAt, setReconfirmAt] = useState<{ result: OverInviteResult; chosen: number } | null>(null);
  if (result.state === "reconfirm" && reconfirmAt?.result !== result) setReconfirmAt({ result, chosen });
  const onSelectionChange = useCallback((n: number) => setChosen(n), []);
  const [latest, setLatest] = useState<{ result: OverInviteResult; fit: number; active: number; expiringSoon: number } | null>(null);
  if (result.state === "reconfirm" && latest?.result !== result) setLatest({ result, fit: result.fit, active: result.active, expiringSoon: result.expiringSoon });
  const fresh = result.state === "reconfirm" ? result : latest;
  const shown = fresh ? { fit: fresh.fit, active: fresh.active, expiringSoon: fresh.expiringSoon } : { fit, active, expiringSoon };
  const serverExtra = result.state === "reconfirm" && reconfirmAt?.result === result && reconfirmAt.chosen === chosen ? result.extra : null;
  const preview = buildOverInvitePreview({ ...shown, extra: serverExtra ?? chosen });
  const notice = result.state === "notice" || result.state === "reconfirm" ? result.notice : null;
  const done = result.state === "progress" ? result : null;
  return (
    <div className="flex flex-col gap-4">
      <OverInviteConfirm
        action={formAction as unknown as (formData: FormData) => void}
        preview={preview}
        batchKey={batchKey}
        notice={notice}
        scopeSummary={buildScopeSummary({ serviceName, windowDays: scope.windowDays, allowedWeekdays: scope.allowedWeekdays, selected: chosen })}
        recipientChooser={
          <>
            <input type="hidden" name="serviceId" value={scope.serviceId} />
            <input type="hidden" name="windowDays" value={scope.windowDays} />
            <input type="hidden" name="allowedWeekdays" value={scope.allowedWeekdays ? scope.allowedWeekdays.join(",") : ""} />
            <RecipientChooser candidates={candidates} onSelectionChange={onSelectionChange} />
          </>
        }
      />
      {done ? (
        <section aria-live="polite" data-testid="over-invite-result" className="flex flex-col gap-2 text-sm">
          <p>
            At confirmation: {done.quantity} confirmed · {done.sent} sent · {done.pending} waiting to send
            {done.skipped > 0 ? ` · ${done.skipped} skipped` : ""}
            {done.failed > 0 ? ` · ${done.failed} not confirmed` : ""}
          </p>
          {done.pending > 0 ? <p>Check your confirmed batches for updates before sending more invitations.</p> : null}
        </section>
      ) : null}
    </div>
  );
}
