"use client";

import type { ReactNode } from "react";
import { Presence } from "@/components/motion/presence";

export function DrawerLayer({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <Presence open={open}>
      <div data-motion="backdrop" className="relative z-50">{children}</div>
    </Presence>
  );
}
