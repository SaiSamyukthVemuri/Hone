"use client";

import { useState, type ComponentProps } from "react";
import { useMountedByClient } from "./mounted-by-client";

export function ContentSwap({
  swapKey,
  reveal = false,
  children,
  ...rest
}: ComponentProps<"div"> & { swapKey?: string | number; reveal?: boolean }) {
  const mountedByClient = useMountedByClient();
  const [seen, setSeen] = useState(() => ({ key: swapKey, turn: reveal && mountedByClient ? 1 : 0 }));
  if (seen.key !== swapKey) setSeen({ key: swapKey, turn: seen.turn + 1 });
  return (
    <div {...rest} data-swap={seen.turn === 0 ? undefined : seen.turn % 2 ? "odd" : "even"}>
      {children}
    </div>
  );
}
