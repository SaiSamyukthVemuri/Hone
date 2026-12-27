export const RETRY_CLICK_MAX = 5;

export type ItemRow = { state: string; reason_class: string | null; issued_at?: string | null };

export type BatchProgress = {
  sent: number;
  waiting: number;
  sending: number;
  unknown: number;
  unknownRetryable: number;
  refused: number;
  skipped: number;
  openingFilled: number;
  openingEnded: number;
  stopped: number;
  ended: number;
  otherFailed: number;
};

export const SENDING_WINDOW_MS = 120_000;

export function tallyItems(rows: readonly ItemRow[], now: number = Date.now()): BatchProgress {
  const t: BatchProgress = { sent: 0, waiting: 0, sending: 0, unknown: 0, unknownRetryable: 0, refused: 0, skipped: 0, openingFilled: 0, openingEnded: 0, stopped: 0, ended: 0, otherFailed: 0 };
  for (const r of rows) {
    if (r.state === "sent") t.sent += 1;
    else if (r.state === "pending" || r.state === "claimed") t.waiting += 1;
    else if (r.state === "issued") {
      const at = r.issued_at ? new Date(r.issued_at).getTime() : NaN;
      if (Number.isFinite(at) && now - at < SENDING_WINDOW_MS) t.sending += 1;
      else t.unknown += 1;
    } else if (r.state === "unknown") {
      t.unknown += 1;
      t.unknownRetryable += 1;
    }
    else if (r.state === "skipped") {
      if (r.reason_class === "owner_stopped") t.stopped += 1;
      else if (r.reason_class === "invitation_ended") t.ended += 1;
      else if (r.reason_class === "opening_filled") t.openingFilled += 1;
      else if (r.reason_class === "opening_expired") t.openingEnded += 1;
      else t.skipped += 1;
    }
    else if (r.state === "failed") {
      if (r.reason_class === "delivery_refused") t.refused += 1;
      else if (r.reason_class === "delivery_unknown") {
        t.unknown += 1;
        t.unknownRetryable += 1;
      }
      else if (r.reason_class === "invitation_ended" || r.reason_class === "invitation_expired") t.ended += 1;
      else t.otherFailed += 1;
    }
  }
  return t;
}

export function ageLabel(iso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
  return `${Math.floor(hrs / 24)} days ago`;
}
