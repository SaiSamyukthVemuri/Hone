"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";

export function RefreshRetryButton({ className }: { className?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => startTransition(() => router.refresh())}
      className={className}
    >
      Try again
    </button>
  );
}
