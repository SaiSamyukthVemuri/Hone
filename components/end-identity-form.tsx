"use client";

import type { ReactNode } from "react";
import { endIdentity } from "@/lib/note-drafts/draft-registry";
import { endBlockDrafts } from "@/lib/sessions/block-draft-scope";

export function EndIdentityForm({ action, children }: { action: () => Promise<void>; children: ReactNode }) {
  return (
    <form
      action={action}
      onSubmit={() => {
        endIdentity();
        endBlockDrafts();
      }}
    >
      {children}
    </form>
  );
}
