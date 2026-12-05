"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { fieldControlClass } from "@/components/ui/field";
import { setStudioFrontDeskFromStudioPage, type StudioFrontDeskResult } from "./actions";

// The one control on Hone Admin -> Studios -> [Studio] -> Front Desk. Every change asks first, through the house ConfirmDialog, in words that name
// the studio and the seat limit. The number confirmed is the number sent: it is captured when the dialog opens, and the input cannot change it
// while the dialog is up. The server action re-checks the admin, and the database decides and audits.

type Props = {
  studioId: string;
  studioName: string;
  on: boolean;
  seatLimit: number;
  seatsActive: number;
  seatsReserved: number;
};

type Pending = { on: true; seats: number } | { on: false };
const MAX = 50;
const seatWord = (n: number) => `${n} receptionist ${n === 1 ? "seat" : "seats"}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The confirmation's title and body, from what the admin is about to do and the studio's numbers as the page read them. */
export function confirmCopy(p: Props, next: Pending): { title: string; description: string; confirmLabel: string; busyLabel: string; tone: "default" | "danger" } {
  const name = p.studioName;
  if (!next.on) {
    return {
      title: `Turn off Front Desk for ${name}?`,
      description:
        `Receptionists who are signed in are stopped at their next action, and none can open Front Desk for ${name}. ` +
        "They stay on the studio's team and can use Front Desk again if it is turned back on. " +
        `${plural(p.seatsReserved, "pending receptionist invitation", "pending receptionist invitations")} will be cancelled; the owner can invite again after Front Desk is turned back on. ` +
        "No other studio changes.",
      confirmLabel: "Turn off Front Desk",
      busyLabel: "Turning off…",
      tone: "danger",
    };
  }
  if (!p.on) {
    return {
      title: `Turn on Front Desk for ${name}?`,
      description:
        `${name} gets Front Desk with ${seatWord(next.seats)}. The owner can then invite receptionists in Settings → Team, up to ${next.seats} at a time. ` +
        "No other studio changes.",
      confirmLabel: "Turn on Front Desk",
      busyLabel: "Turning on…",
      tone: "default",
    };
  }
  const over = p.seatsActive - next.seats;
  const waiting = p.seatsActive + p.seatsReserved - next.seats;
  const consequence =
    over > 0
      ? ` ${plural(over, "receptionist", "receptionists")} would be over the limit and can't use Front Desk until the owner frees a seat.`
      : waiting > 0
        ? ` ${plural(waiting, "pending receptionist invitation", "pending receptionist invitations")} can't be accepted until a seat is free.`
        : "";
  return {
    title: `Change the seat limit for ${name}?`,
    description: `${name}'s receptionist seat limit goes from ${p.seatLimit} to ${next.seats}.${consequence} No other studio changes.`,
    confirmLabel: "Save seat limit",
    busyLabel: "Saving…",
    tone: "default",
  };
}

export function FrontDeskControl(props: Props) {
  const { studioId, on, seatLimit } = props;
  const router = useRouter();
  const [seats, setSeats] = useState(String(seatLimit > 0 ? seatLimit : 1));
  const [inputError, setInputError] = useState<string | null>(null);
  const [next, setNext] = useState<Pending | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [result, setResult] = useState<StudioFrontDeskResult | null>(null);
  const [pending, startTransition] = useTransition();
  // One request per confirmation, even if two presses land before the disabled state paints.
  const inFlight = useRef(false);

  function ask(target: Pending) {
    setResult(null);
    setDialogError(null);
    setNext(target);
  }

  function askWithSeats(sameMeansNothing: boolean) {
    const n = /^\d{1,2}$/.test(seats.trim()) ? Number(seats.trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX) {
      setInputError(`Enter a whole number from 1 to ${MAX}.`);
      return;
    }
    if (sameMeansNothing && n === seatLimit) {
      setInputError(`The seat limit is already ${n}.`);
      return;
    }
    setInputError(null);
    ask({ on: true, seats: n });
  }

  function confirm() {
    if (!next || inFlight.current) return;
    inFlight.current = true;
    const fd = new FormData();
    fd.set("studioId", studioId);
    fd.set("on", next.on ? "true" : "false");
    if (next.on) fd.set("seatLimit", String(next.seats));
    startTransition(async () => {
      try {
        const out = await setStudioFrontDeskFromStudioPage(fd);
        if (out.ok || out.otherStudiosListed) {
          setNext(null);
          setResult(out);
          if (out.ok) router.refresh();
        } else {
          setDialogError(out.message);
        }
      } catch {
        setDialogError("The result is UNKNOWN: the change may or may not have been saved. Reload this page and check before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  const copy = next ? confirmCopy(props, next) : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5 text-sm">
          Receptionist seats
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX}
            step={1}
            value={seats}
            onChange={(e) => { setSeats(e.target.value); setInputError(null); }}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError ? "front-desk-seats-error" : undefined}
            className={fieldControlClass({ fullWidth: false, className: "w-28" })}
          />
        </label>
        {on ? (
          <Button variant="secondary" onClick={() => askWithSeats(true)}>Save seat limit…</Button>
        ) : (
          <Button variant="primary" onClick={() => askWithSeats(false)}>Turn on Front Desk…</Button>
        )}
      </div>
      {inputError ? <p id="front-desk-seats-error" role="alert" className="text-sm text-red-700 dark:text-red-400">{inputError}</p> : null}
      {on ? (
        <div>
          <Button variant="danger" onClick={() => ask({ on: false })}>Turn off Front Desk…</Button>
        </div>
      ) : null}
      <div role="status" aria-live="polite">
        {result ? (
          <p className={`rounded border px-3 py-2 text-sm ${result.ok ? "border-green-600" : "border-red-600"}`}>
            {result.message}
            {result.otherStudiosListed ? <> <Link href="/admin/front-desk" className="underline">Open Admin &gt; Front desk</Link></> : null}
          </p>
        ) : null}
      </div>
      {copy ? (
        <ConfirmDialog
          open
          title={copy.title}
          description={copy.description}
          confirmLabel={copy.confirmLabel}
          busyLabel={copy.busyLabel}
          tone={copy.tone}
          pending={pending}
          error={dialogError}
          onConfirm={confirm}
          onCancel={() => setNext(null)}
        />
      ) : null}
    </div>
  );
}
