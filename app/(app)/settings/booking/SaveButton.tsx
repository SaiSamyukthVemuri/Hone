"use client";

import { PendingButton } from "@/components/pending-button";

export function SaveButton({ idleLabel }: { idleLabel: string }) {
  return (
    <PendingButton variant="primary">
      {idleLabel}
    </PendingButton>
  );
}
