"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { useStarted } from "@/lib/forms/early-answers";
import {
  deliveryGuidance, deliveryKinds, deliveryStates, type DeliveryCursor, type DeliveryPage,
} from "@/lib/sms/owner-delivery-history";
import { readOwnerDeliveryHistory } from "./delivery-actions";

type View = { attention: boolean; cursors: DeliveryCursor[]; page: DeliveryPage | "loading" | "failed" };

function displayTime(at: string, timezone: string | null) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }).format(new Date(at));
  } catch {
    return at.slice(0, 16).replace("T", " ") + " UTC";
  }
}

export function OwnerDeliveryHistory({ studioId, timezone }: { studioId: string; timezone: string | null }) {
  const started = useStarted();
  const [view, setView] = useState<View | null>(null);
  const latest = useRef(0);

  async function load(attention: boolean, cursors: DeliveryCursor[]) {
    const request = ++latest.current;
    setView({ attention, cursors, page: "loading" });
    const page = await readOwnerDeliveryHistory(studioId, attention, cursors.at(-1) ?? null).catch(() => null);
    if (request === latest.current) setView({ attention, cursors, page: page ?? "failed" });
  }

  const next = view && typeof view.page === "object" ? view.page.next : null;
  return (
    <Card as="section" aria-label="Message delivery" className="text-sm">
      <h2 className="font-medium">Message delivery</h2>
      <details inert={!started} data-testid="owner-delivery-history" onToggle={(event) => {
        if (event.currentTarget.open) void load(true, []);
        else {
          latest.current++;
          setView(null);
        }
      }}>
        <summary className={cx("min-h-11 cursor-pointer rounded py-3 underline underline-offset-4", FOCUS_RING)}>
          View delivery history
        </summary>
        <p className="text-fg-muted">
          Times show when attempts started in the last 14 days. Some messages aren’t tracked.
          Reports can arrive later. Provider acceptance doesn’t confirm delivery.
        </p>
        <p className="mt-2 text-fg-muted">
          This history can’t match texts to emails, even at the same time.
          Don’t send another message based on this list. Always respect opt-outs.
        </p>
        {view && (
          <>
            <div className="my-3 flex flex-wrap gap-2">
              <Button aria-pressed={view.attention} variant={view.attention ? "primary" : "secondary"}
                onClick={() => void load(true, [])}>Needs attention</Button>
              <Button aria-pressed={!view.attention} variant={view.attention ? "secondary" : "primary"}
                onClick={() => void load(false, [])}>All attempts</Button>
              <Button variant="quiet" onClick={() => void load(view.attention, [])}>Refresh</Button>
            </div>
            {view.page === "loading" && <p role="status">Loading delivery history…</p>}
            {view.page === "failed" && (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert">We couldn’t load delivery history. Check your selected studio and try again.</p>
                <Button onClick={() => void load(view.attention, view.cursors)}>Try again</Button>
              </div>
            )}
            {typeof view.page === "object" && (
              <>
                <p role="status" className="text-fg-muted">{view.page.items.length
                  ? `Page ${view.cursors.length + 1} · Newest first`
                  : view.attention ? "No recorded delivery issues on this page." : "No recorded attempts on this page."}</p>
                <ul className="divide-y divide-line">
                  {view.page.items.map((row) => {
                    const guide = deliveryGuidance(row);
                    return (
                      <li key={row.tie} className="py-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <span className="font-medium">{row.channel === "sms" ? "Text" : "Email"} · {deliveryKinds[row.purpose]}</span>
                          <time className="text-xs text-fg-muted" dateTime={row.attempted_at}>{displayTime(row.attempted_at, timezone)}</time>
                        </div>
                        <p>{deliveryStates[row.status]}</p>
                        {guide && <p className="text-fg-muted">{guide}</p>}
                      </li>
                    );
                  })}
                </ul>
                <div className="flex flex-wrap gap-3">
                  {view.cursors.length > 0 && <Button onClick={() => void load(view.attention, view.cursors.slice(0, -1))}>Newer attempts</Button>}
                  {next && <Button onClick={() => void load(view.attention, [...view.cursors, next])}>Older attempts</Button>}
                </div>
              </>
            )}
          </>
        )}
      </details>
    </Card>
  );
}
