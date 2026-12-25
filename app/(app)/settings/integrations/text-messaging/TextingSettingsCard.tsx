"use client";

import { useId, useState, useTransition } from "react";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { StatusPill } from "@/components/ui/status-pill";
import { displayTextNumber, type TextNumber } from "@/lib/sms/texting-overview";
import type { OwnNumberProgress } from "@/lib/sms/texting-setup-view";
import { setStudioSmsSettingsAction } from "../../studio/sms-settings-actions";
import { setWaitlistTextsAction } from "../../waitlist/texts-actions";
import { LearnMore } from "./LearnMore";
import { StepCheck } from "./SetupProgress";

const STUDIO_TEXTS = [
  { key: "send_confirmation_sms", label: "Booking confirmations" },
  { key: "send_24h_sms_reminders", label: "24-hour reminders" },
  { key: "send_2h_sms_reminders", label: "2-hour reminders" },
] as const;
const WAITLIST_TEXTS = { key: "send_waitlist_invitation_sms", label: "Waitlist notifications" } as const;
const TOGGLES = [...STUDIO_TEXTS, WAITLIST_TEXTS] as const;

type Key = (typeof TOGGLES)[number]["key"];
export type TextSwitches = Record<Key, boolean>;
export type CardStatus = "on" | "test_site" | "not_live" | "limit_day" | "limit_month" | "paused" | "suspended" | "unreadable";

const NOT_SENDING: Record<Exclude<CardStatus, "on" | "test_site">, string> = {
  not_live: "Texting isn't live yet",
  limit_day: "Today's limit of texts is reached. Emails still go out, and texts start again by tomorrow.",
  limit_month: "This month's limit of texts is reached. Emails still go out. Contact Hone support to raise it.",
  paused: "Texting is paused. Contact Hone support.",
  suspended: "Your number can't send texts right now. Hone is looking into it.",
  unreadable: "Texting couldn't be checked. Reload to try again.",
};
const OWN_NUMBER: Record<OwnNumberProgress["state"], string> = {
  setting_up: "is still being set up.",
  waiting: "is waiting for approval.",
  needs_changes: "isn't ready yet. Hone is looking into it.",
};
const SAVE_FAILED = "That didn't save. Try again.";

const learnMore = (shared: boolean) => [
  "Only clients who agreed to texts get them.",
  shared ? "If a client replies STOP, texts from every studio using the shared number stop for them." : "If a client replies STOP, Hone stops texting them.",
  "Reminders go out between 8 am and 9 pm, your studio's time.",
  "Emails have their own settings and don't change here.",
];

function save(key: Key, on: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const form = new FormData();
  form.set(key, String(on));
  return key === WAITLIST_TEXTS.key ? setWaitlistTextsAction(form) : setStudioSmsSettingsAction(form);
}

export function TextingSettingsCard({ status, number, initial, ownNumber = null }: { status: CardStatus; number: TextNumber | null; initial: TextSwitches; ownNumber?: OwnNumberProgress | null }) {
  const titleId = useId();
  const [switches, setSwitches] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [saving, start] = useTransition();
  const sends = status === "on" || status === "test_site";
  const enabled = sends && TOGGLES.some(({ key }) => switches[key]);

  function toggle(key: Key) {
    const previous = switches;
    const next = { ...switches, [key]: !switches[key] };
    setSwitches(next);
    setError(null);
    setSaved("");
    start(async () => {
      const out = await save(key, next[key]).catch(() => ({ ok: false as const, error: SAVE_FAILED }));
      if (out.ok) {
        setSaved(`${TOGGLES.find((t) => t.key === key)?.label} ${next[key] ? "on" : "off"}. Saved.`);
        return;
      }
      setSwitches(previous);
      setError(out.error);
    });
  }

  return (
    <Card as="section" aria-labelledby={titleId} data-testid="texting-settings" data-texting-status={status} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {enabled ? <StepCheck /> : null}
        <h3 id={titleId} className="text-base font-semibold">{enabled ? "Texting enabled" : sends ? "All texts are off" : NOT_SENDING[status]}</h3>
        {status === "test_site" ? <StatusPill tone="info">Test site</StatusPill> : null}
      </div>
      {ownNumber ? (
        <p data-testid="own-number-status" className="text-sm">
          Your own number{ownNumber.phone ? <strong className="tabular-nums"> {displayTextNumber(ownNumber.phone)}</strong> : null} {OWN_NUMBER[ownNumber.state]}
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line text-sm">
        {number ? (
          <li className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-1">
            <span>Sending number</span>
            <span className="font-medium tabular-nums">{displayTextNumber(number.phone)}</span>
          </li>
        ) : null}
        {TOGGLES.map(({ key, label }) => (
          <li key={key} className="flex min-h-11 items-center justify-between gap-4 py-1">
            <span>{label}</span>
            <button
              type="button"
              onClick={() => toggle(key)}
              disabled={saving}
              aria-pressed={switches[key]}
              aria-label={label}
              className={cx("inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end rounded-md disabled:opacity-50", FOCUS_RING)}
            >
              <span aria-hidden="true" className={cx("relative h-6 w-11 rounded-full transition", switches[key] ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-neutral-700")}>
                <span className={cx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all dark:bg-neutral-950", switches[key] ? "left-[1.375rem]" : "left-0.5")} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p role="status" className="min-h-5 text-sm">{saved}</p>
      {error ? <p role="alert" className="text-sm text-danger-fg">{error}</p> : null}
      <LearnMore items={learnMore(number?.kind === "shared")} />
    </Card>
  );
}
