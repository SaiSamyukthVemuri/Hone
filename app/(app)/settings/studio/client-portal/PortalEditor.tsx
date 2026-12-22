"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { PortalGreeting, PortalOverview } from "@/app/portal/PortalOverview";
import { Button } from "@/components/ui/button";
import { DISCLOSURE_CHEVRON, DISCLOSURE_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { ErrorState } from "@/components/ui/feedback-state";
import { fieldControlClass } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { SwitchRow } from "@/components/ui/switch";
import { defaultPortalPresentation, parsePortalPresentation, portalCopyLimits, type PortalPresentation, type PortalSection } from "@/lib/portal/presentation";
import { editPortalPresentation } from "./actions";

const fieldClass = fieldControlClass({ className: "mt-1" });
const helperClass = "text-sm text-fg-muted";

const sampleVisit = {
  id: "preview-visit", startsAt: "2027-03-12T15:00:00Z", endsAt: "2027-03-12T15:30:00Z",
  durationMinutes: 30, serviceName: "Sample appointment", manageToken: null,
};
const sectionNames = defaultPortalPresentation().sections;

type Props = {
  studioId: string;
  studioName: string;
  timezone: string;
  initial: PortalPresentation;
  initialRevision: number;
  initiallyClassic: boolean;
};

export function PortalEditor({ studioId, studioName, timezone, initial, initialRevision, initiallyClassic }: Props) {
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [revision, setRevision] = useState(initialRevision);
  const [classic, setClassic] = useState(initiallyClassic);
  const [preview, setPreview] = useState(false);
  const [firstVisit, setFirstVisit] = useState(true);
  const [pending, startTransition] = useTransition();
  const [running, setRunning] = useState<"save" | "publish" | "classic" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  function updateSection(id: PortalSection["id"], patch: Partial<Omit<PortalSection, "id">>) {
    setDraft((current) => ({ ...current, sections: current.sections.map(s => s.id === id ? { ...s, ...patch } : s) }));
  }

  function moveSection(index: number, offset: -1 | 1) {
    setDraft((current) => {
      const sections = [...current.sections];
      [sections[index], sections[index + offset]] = [sections[index + offset], sections[index]];
      return { ...current, sections };
    });
  }

  function change(operation: "save" | "publish" | "classic") {
    if (pending || mustReload) return;
    setError(""); setMessage("");
    const copy = parsePortalPresentation(draft);
    const sendsCopy = operation === "save" || (operation === "classic" && revision === 0);
    if (sendsCopy && !copy) {
      setError("Give the welcome message and each overview section a heading before saving.");
      return;
    }
    setRunning(operation);
    startTransition(async () => {
      try {
        const result = await editPortalPresentation(studioId, revision, operation, sendsCopy ? copy : undefined);
        if (!result.ok) {
          setError(result.error);
          if (result.reload) setMustReload(true);
          return;
        }
        setRevision(result.revision);
        if (sendsCopy && copy) { setDraft(copy); setSaved(copy); }
        if (operation !== "save") setClassic(operation === "classic");
        setMessage(operation === "save" ? "Draft saved." : operation === "publish" ? "Portal published." : "Clients now see the classic portal.");
      } catch {
        setMustReload(true);
        setError("The result could not be confirmed. Reload to see which portal is live.");
      }
    });
  }

  return <div className="flex flex-col gap-4">
    <Panel title="What clients see now" headingLevel={3} aside={<StatusPill tone={classic ? "neutral" : "success"}>{classic ? "Classic" : "Live"}</StatusPill>}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p>Clients currently see the <strong>{classic ? "classic portal" : "new portal"}</strong>.</p>
          {classic && <p className={helperClass}>To go back to the new portal, preview it and publish.</p>}
        </div>
        {!classic && <Button disabled={pending || mustReload} pending={pending && running === "classic"} onClick={() => change("classic")}>Switch to classic</Button>}
      </div>
    </Panel>
    <div role="status" aria-live="polite" className={message ? "flex items-center gap-1.5 text-sm" : "sr-only"}>{message && <SuccessCheck />}<p>{message}</p></div>
    {error && <ErrorState title={error} retry={mustReload ? { onRetry: () => window.location.reload() } : undefined} retryLabel="Reload settings" />}
    <fieldset disabled={pending || mustReload} className="flex min-w-0 flex-col gap-4">
      {preview ? <>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div><h3 className="text-xl font-medium">Client preview</h3><p className={helperClass}>Sample client and appointments at {studioName}.</p></div>
          <label className="text-sm">Sample client
            <select className={fieldClass} value={firstVisit ? "new" : "returning"} onChange={e => setFirstVisit(e.target.value === "new")}>
              <option value="new">First visit · forms due</option><option value="returning">Returning · forms complete</option>
            </select>
          </label>
        </div>
        <div className="rounded-xl border border-line bg-white p-4 text-neutral-900 sm:p-6">
          <PortalGreeting presentation={draft} studioName={studioName} firstName="Alex" />
          <PortalOverview preview presentation={draft} studioName={studioName} firstName="Alex" timezone={timezone}
            upcoming={[sampleVisit]} formsDue={firstVisit ? 2 : 0} unreadCount={0} hasTasks={firstVisit}
            hasPayment={!firstVisit} canBook hasCare signedFormsCount={firstVisit ? 0 : 2} />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setPreview(false)}>Back to editing</Button>
          <Button variant="primary" disabled={!revision || dirty} pending={pending && running === "publish"} onClick={() => change("publish")}>{classic ? "Publish new portal" : "Publish portal"}</Button>
        </div>
        {(!revision || dirty) && <p className={helperClass}>Save your draft before publishing.</p>}
      </> : <>
        <Panel title="Welcome and contact" headingLevel={3} className="gap-4">
          <label className="text-sm">Public contact name
            <input className={fieldClass} maxLength={portalCopyLimits.owner} value={draft.ownerName}
              placeholder={studioName} onChange={e => setDraft({ ...draft, ownerName: e.target.value })} />
            <span className={helperClass}>Leave blank to use the studio name.</span>
          </label>
          <label className="text-sm">Welcome heading
            <input className={fieldClass} required maxLength={portalCopyLimits.title} value={draft.welcomeHeading}
              onChange={e => setDraft({ ...draft, welcomeHeading: e.target.value })} />
          </label>
          <label className="text-sm">Welcome message
            <textarea className={fieldClass} maxLength={portalCopyLimits.description} value={draft.welcomeMessage}
              onChange={e => setDraft({ ...draft, welcomeMessage: e.target.value })} />
          </label>
          <p className={helperClass}>Use {"{client}"} for the client’s first name, {"{studio}"} for the studio name, or {"{owner}"} for your public contact name.</p>
        </Panel>
        <Panel title="Overview sections" headingLevel={3}>
          <p className={helperClass}>Choose the order and wording clients see on their overview. They can always reach their visits, required forms and records from the portal menu.</p>
          {draft.sections.map((s, index) => {
            const original = sectionNames.find(item => item.id === s.id)!.title;
            return <details key={s.id} className="group -mx-2 border-t border-line">
              <summary className={cx("flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-sm font-medium [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
                <span className="min-w-0 flex-1">{original}</span>
                <StatusPill tone={s.visible ? "success" : "neutral"}>{s.visible ? "Shown" : "Hidden"}</StatusPill>
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={cx("size-4 shrink-0 text-fg-muted", DISCLOSURE_CHEVRON)}><path d="m4 6 4 4 4-4" /></svg>
              </summary>
              <div className="grid gap-3 px-2 pb-4 pt-2">
                <SwitchRow label="Show on overview" checked={s.visible} onChange={e => updateSection(s.id, { visible: e.target.checked })} />
                <label className="text-sm">Section heading<input className={fieldClass} required maxLength={portalCopyLimits.title} value={s.title} onChange={e => updateSection(s.id, { title: e.target.value })} /></label>
                <label className="text-sm">Section description<textarea className={fieldClass} maxLength={portalCopyLimits.description} value={s.description} onChange={e => updateSection(s.id, { description: e.target.value })} /></label>
                <div className="flex gap-2">
                  <Button disabled={index === 0} aria-label={'Move ' + original + ' up'} onClick={() => moveSection(index, -1)}>Move up</Button>
                  <Button disabled={index === draft.sections.length - 1} aria-label={'Move ' + original + ' down'} onClick={() => moveSection(index, 1)}>Move down</Button>
                </div>
              </div>
            </details>;
          })}
        </Panel>
        <nav aria-label="Studio content settings" className="flex flex-wrap gap-x-5 text-sm underline underline-offset-2 [&>a]:inline-flex [&>a]:min-h-11 [&>a]:items-center">
          <Link href="/settings/forms/postcare">Edit care instructions and contact email</Link>
          <Link href="/settings/forms/cancellation-policy">Edit appointment policies</Link>
          <Link href="/settings/consent">Manage consent templates</Link>
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => change("save")} disabled={!dirty && revision > 0} pending={pending && running === "save"}>Save draft</Button>
          <Button variant="primary" onClick={() => { setError(""); setPreview(true); }}>Preview as client</Button>
          {dirty && <span className={helperClass}>Unsaved changes</span>}
        </div>
      </>}
    </fieldset>
  </div>;
}
