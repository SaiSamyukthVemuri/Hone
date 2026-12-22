"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { SuccessCheck } from "@/components/ui/success-check";

import { exportStudioDataAction } from "./actions";

function base64ToBlob(base64: string, mime: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function ExportButton() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [doneAt, setDoneAt] = useState<number | null>(null);

  function handleClick() {
    setError(null);
    startTransition(async () => {
      const result = await exportStudioDataAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const blob = base64ToBlob(result.base64, "application/zip");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 500);
      setDoneAt(Date.now());
      window.setTimeout(() => setDoneAt(null), 2500);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-4">

      <Button
        variant="primary"
        onClick={handleClick}
        pending={pending}
      >
        Export data
      </Button>
      <span role="status" aria-live="polite" className="text-sm">
        {doneAt ? (
          <span className="flex items-center gap-1.5"><SuccessCheck />Download started</span>
        ) : null}
      </span>
      {error && (
        <span role="alert" className="text-sm text-danger-fg">
          {error}
        </span>
      )}
    </div>
  );
}
