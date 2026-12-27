"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { discardStudioDraftAction } from "../studios/new/actions";

export function DiscardDraftButton({ draftId, name }: { draftId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const discard = () =>
    start(async () => {
      const result = await discardStudioDraftAction(draftId).catch(() => ({ status: "failed" as const }));
      if (result.status === "failed") return setError("The draft was not discarded. Try again.");
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button variant="quiet" size="sm" className="z-10" aria-label={`Discard draft ${name}`} onClick={() => { setError(null); setOpen(true); }}>Discard</Button>
      <ConfirmDialog open={open} title="Discard this draft?" description={`${name} was never created and nothing was sent. The draft leaves this list.`} confirmLabel="Discard draft" tone="danger" pending={pending} error={error} onConfirm={discard} onCancel={() => setOpen(false)} />
    </>
  );
}
