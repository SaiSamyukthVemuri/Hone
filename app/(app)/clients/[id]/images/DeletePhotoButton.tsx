"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { archiveTreatmentImageAction } from "./actions";

function showConfirmation(node: HTMLDialogElement | null) {
  if (node && !node.open) node.showModal?.();
}

export function DeletePhotoButton({ clientId, imageId, label, thumbnail, onDeleted }: {
  clientId: string;
  imageId: string;
  label: string;
  thumbnail?: string | null;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function remove() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await archiveTreatmentImageAction({ clientId, imageId });
        if (!result.ok) {
          setError(result.error);
          return;
        }
      } catch {
        setError("Could not confirm deletion. Refresh the gallery to check the photo.");
        return;
      }
      setConfirming(false);
      onDeleted?.();
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="quiet"
        size="sm"
        className="inline-flex items-center gap-1.5"
        aria-label={`Delete ${label}`}
        aria-haspopup="dialog"
        disabled={pending}
        onClick={() => { setError(null); setConfirming(true); }}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
        </svg>
        Delete
      </Button>
      {confirming && (
        <dialog
          ref={showConfirmation}
          onClose={() => setConfirming(false)}
          aria-label="Delete photo"
          data-testid="delete-photo-dialog"
          onCancel={(event) => { if (pending) event.preventDefault(); }}
          className="m-auto max-h-[92vh] w-[min(420px,94vw)] space-y-3 rounded-lg border border-line bg-surface p-5 text-left text-sm text-fg backdrop:bg-black/40"
        >
          <h2 className="text-lg font-semibold">Delete photo from gallery?</h2>
          {thumbnail && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={thumbnail} alt="" className="max-h-40 w-full rounded-md object-contain" />
          )}
          <p className="break-words font-medium">{label}</p>
          <p className="text-fg-muted">This removes the photo from the gallery and comparisons. The original stays archived.</p>
          {error && <p role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={pending} onClick={(event) => event.currentTarget.closest("dialog")?.close()}>Cancel</Button>
            <Button variant="danger" pending={pending} busyLabel="Deleting…" onClick={remove}>Delete photo</Button>
          </div>
        </dialog>
      )}
    </>
  );
}
