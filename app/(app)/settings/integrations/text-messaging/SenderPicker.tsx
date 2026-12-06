"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import {
  connectSenderNumberAction,
  searchSenderNumbersAction,
  selectSenderNumberAction,
} from "./actions";

// HON-93 (e): the owner chooses how the studio gets its ONE sending number: pick a new one, or connect one the studio already has.
// Every decision is server-side (./actions.ts, lib/sms/sender-picker.ts); this form only collects input and shows the answer.

function Status({ message, ok }: { message: string | null; ok: boolean }) {
  if (!message) return null;
  return (
    <p role="status" data-testid="sender-picker-status" data-ok={ok ? "true" : "false"} className="text-sm">
      {message}
    </p>
  );
}

function TestDestination() {
  return (
    <FieldLabel label="Your mobile number, for one test text" required hint="Only you receive this text. It confirms the number works.">
      <input name="testDestination" type="tel" autoComplete="tel" required className={fieldControlClass()} />
    </FieldLabel>
  );
}

export function SenderPicker() {
  const [mode, setMode] = useState<"select" | "connect">("select");
  const [found, search, searching] = useActionState(searchSenderNumbersAction, PICKER_IDLE);
  const [selected, select, selecting] = useActionState(selectSenderNumberAction, PICKER_IDLE);
  const [connected, connect, connecting] = useActionState(connectSenderNumberAction, PICKER_IDLE);
  const candidates = found.ok ? (found.candidates ?? []) : [];

  return (
    <div data-testid="sender-picker" className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">Set up the sending number</h3>
      <div role="group" aria-label="How to set up the number" className="flex flex-wrap gap-2">
        <Button variant={mode === "select" ? "primary" : "secondary"} aria-pressed={mode === "select"} onClick={() => setMode("select")}>
          Choose a new number
        </Button>
        <Button variant={mode === "connect" ? "primary" : "secondary"} aria-pressed={mode === "connect"} onClick={() => setMode("connect")}>
          Connect an existing number
        </Button>
      </div>

      {mode === "select" ? (
        <>
          <form action={search} className="flex flex-col gap-3">
            <FieldLabel label="Country" required>
              <select name="country" defaultValue="US" className={fieldControlClass()}>
                <option value="US">United States</option>
                <option value="CA">Canada</option>
              </select>
            </FieldLabel>
            <FieldLabel label="Area code" hint="Optional. Leave blank to see any available number.">
              <input name="areaCode" inputMode="numeric" pattern="[0-9]{2,5}" className={fieldControlClass()} />
            </FieldLabel>
            <Button type="submit" pending={searching} busyLabel="Searching…">Find numbers</Button>
            <Status message={found.message} ok={found.ok} />
          </form>

          {candidates.length > 0 && found.ok && (
            <form action={select} className="flex flex-col gap-3" data-testid="sender-picker-candidates">
              <input type="hidden" name="country" value={found.country ?? ""} />
              <input type="hidden" name="areaCode" value={found.areaCode ?? ""} />
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">Choose one number</legend>
                {candidates.map((c, i) => (
                  <label key={c.phoneNumber} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="phoneNumber" value={c.phoneNumber} required defaultChecked={i === 0} />
                    {c.formatted}
                    {c.locality || c.region ? ` (${[c.locality, c.region].filter(Boolean).join(", ")})` : ""}
                  </label>
                ))}
              </fieldset>
              <TestDestination />
              <Button type="submit" variant="primary" pending={selecting} busyLabel="Setting up…">Use this number</Button>
              <Status message={selected.message} ok={selected.ok} />
            </form>
          )}
        </>
      ) : (
        <form action={connect} className="flex flex-col gap-3">
          <FieldLabel label="Country" required>
            <select name="country" defaultValue="US" className={fieldControlClass()}>
              <option value="US">United States</option>
              <option value="CA">Canada</option>
            </select>
          </FieldLabel>
          <FieldLabel label="Existing number" required hint="The number Hone already holds for your studio.">
            <input name="phoneNumber" type="tel" required className={fieldControlClass()} />
          </FieldLabel>
          <FieldLabel label="Messaging service ID" required hint="Starts with MG. Hone support gives you this.">
            <input name="messagingServiceSid" required pattern="MG[0-9a-fA-F]{32}" className={fieldControlClass()} />
          </FieldLabel>
          <TestDestination />
          <Button type="submit" variant="primary" pending={connecting} busyLabel="Connecting…">Connect this number</Button>
          <Status message={connected.message} ok={connected.ok} />
        </form>
      )}
    </div>
  );
}
