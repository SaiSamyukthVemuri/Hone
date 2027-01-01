import type { AppointmentDisplayStatus } from "./appointment-display-status";

const GLYPH: Partial<Record<AppointmentDisplayStatus, { filled: boolean; path: string }>> = {
  completed: { filled: true, path: "M5 8.2 7.2 10.4 11.2 6" },
  done: { filled: false, path: "M8 4.8V8l2.2 1.6" },
  no_show: { filled: false, path: "M5.8 5.8 10.2 10.2M10.2 5.8 5.8 10.2" },
};

export function AppointmentStatusMark({ status, className = "" }: { status: AppointmentDisplayStatus; className?: string }) {
  const glyph = GLYPH[status];
  if (!glyph) return null;
  return (
    <svg aria-hidden="true" data-status-mark={status} viewBox="0 0 16 16" fill="none" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={`inline-block size-3 shrink-0 ${className}`}>
      <circle cx="8" cy="8" r="6.6" stroke="currentColor" fill={glyph.filled ? "currentColor" : "none"} />
      <path d={glyph.path} stroke={glyph.filled ? "white" : "currentColor"} />
    </svg>
  );
}
