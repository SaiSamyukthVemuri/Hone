"use client";

import { FOCUS_RING, cx } from "@/components/ui/control-base";

export function MarkReadButton({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Mark as read: ${title}`}
      title="Mark as read"
      onClick={onPress}
      className={cx("flex size-11 shrink-0 items-center justify-center self-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg", FOCUS_RING)}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
    </button>
  );
}
