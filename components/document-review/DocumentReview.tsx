"use client";

import { lazy, Suspense, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SelectedMachine } from "@/lib/document-review/supported";
import type { ScanKind } from "@/lib/document-review/types";

const Reader = lazy(() => import("./Reader"));

const titles = {
  card: "Read treatment card",
  machine: "Read machine screen",
  insurance: "Read insurance document",
  receipt: "Read receipt on this device",
};

export type ReviewProps = {
  kind: ScanKind;
  selected?: SelectedMachine;
  onApply?: (values: Record<string, string>) => void;
};

export function DocumentReview(props: ReviewProps) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (process.env.NEXT_PUBLIC_HONE_DOCUMENT_REVIEW !== "1") return null;
  return (
    <div className="min-w-0 text-sm ph-no-capture" data-sentry-block="">
      <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Close and clear" : titles[props.kind]}
      </Button>
      {open && (
        <Suspense fallback={<p role="status">Opening reader…</p>}>
          <Reader {...props} close={close} />
        </Suspense>
      )}
    </div>
  );
}
