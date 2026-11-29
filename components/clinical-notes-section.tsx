"use client";

// Dedicated CONSULTATION notes + SKIN/HAIR ANALYSIS clinical records
// (migration 0126), presented as TWO clearly-separate cards. Each card shows
// the current entry (dated + attributed), an "Add note" form, a "Revise" flow
// (append-only correction that supersedes the current entry), and dated
// history. Used on three surfaces via the `variant` prop:
//   * "full"   , the client-profile "Consultation" tab (default open history)
//   * "compact", inline on session charting + appointment prep (history
//                 collapsed; same add/revise write path)
//
// Write path safety:
//   * Forms post to the server actions (addClinicalNoteAction /
//     reviseClinicalNoteAction), which re-derive the studio + practitioner from
//     auth and read-back-verify the persisted row. This component NEVER assumes
//     a save succeeded. It only updates local state from the verified note the
//     action returns.
//   * The Save button is disabled while a submit is in flight (no accidental
//     double submission), and on failure the form STAYS OPEN with the entered
//     text intact (no silent loss, no duplicate-creating retry).
//   * A stale-revision conflict surfaces a distinct message + a Reload action.
//
// This component must NOT be imported by any client-portal, public-booking,
// email, or SMS surface. It is authenticated practitioner UI only.

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { useNoteDraft } from "@/lib/note-drafts/use-note-draft";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { discardKey, latestDraft, subscribeSaved, type DraftActions } from "@/lib/note-drafts/draft-registry";
import { setEditorUnsaved } from "@/lib/note-drafts/unsaved-text";
import { NoteDraftStatus, NoteDraftsUnavailableNotice } from "@/components/note-draft-status";
import { DRAFT_COPY, targetFor, type NoteDraftFields, type NoteDraftKey, type StoredNoteDraft } from "@/lib/note-drafts/types";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { formatClinicalDate } from "@/lib/clinical-notes/clinical-date";
import { authorLabel } from "@/lib/attribution";
import type {
  ClientClinicalNote,
  ClinicalNoteKind,
  ClinicalNoteWithAuthor,
} from "@/lib/types/database";

export type ClinicalNoteActionResult =
  | { ok: true; note: ClientClinicalNote; author_name: string | null }
  | {
      ok: false;
      code: "invalid" | "not_found" | "stale_revision" | "draft_ended" | "error";
      error: string;
    };

type ClinicalNoteAction = (formData: FormData) => Promise<ClinicalNoteActionResult>;

export type ClinicalNoteSectionData = {
  kind: ClinicalNoteKind;
  label: string;
  description: string;
  placeholder: string;
  notes: ClinicalNoteWithAuthor[];
  total: number;
};

type Props = {
  clientId: string;
  variant?: "full" | "compact";
  sections: ClinicalNoteSectionData[];
  addAction: ClinicalNoteAction;
  reviseAction: ClinicalNoteAction;
  // Deep link to the full profile tab (compact surfaces show a "View all" link).
  profileHref?: string;
  // Deep link to the print/export view.
  printHref?: string;
  // HON-130: the caller's own autosaved drafts for this client and the actions that save them. Omit both to disable autosave.
  drafts?: StoredNoteDraft[];
  draftActions?: DraftActions;
  /** The page could not read the caller's saved drafts: a notice with a Reload control is shown, the page passes no draftActions (no autosave) and Save is DISABLED, because a Save would end a draft nobody could see. */
  draftsUnavailable?: boolean;
};

const AREA_ENABLED_KINDS: ReadonlyArray<ClinicalNoteKind> = ["skin_hair_analysis"];

function sortNotes(notes: ClinicalNoteWithAuthor[]): ClinicalNoteWithAuthor[] {
  return [...notes].sort(
    (a, b) =>
      new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime() ||
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

// Latest = newest (occurred_at, created_at) row not superseded by any other row.
function deriveLatest(
  notes: ClinicalNoteWithAuthor[],
): ClinicalNoteWithAuthor | null {
  const superseded = new Set(
    notes.map((n) => n.supersedes_note_id).filter((x): x is string => !!x),
  );
  return sortNotes(notes).find((n) => !superseded.has(n.id)) ?? null;
}

function withDerivedSupersede(
  notes: ClinicalNoteWithAuthor[],
): ClinicalNoteWithAuthor[] {
  const superseded = new Set(
    notes.map((n) => n.supersedes_note_id).filter((x): x is string => !!x),
  );
  return notes.map((n) => ({ ...n, is_superseded: superseded.has(n.id) }));
}

// `occurred_at` is a CALENDAR DATE (the form posts `YYYY-MM-DD` into a
// timestamptz, so it lands at midnight UTC). Converting it into the viewer's
// zone showed the PREVIOUS day in every negative UTC offset: every Canadian
// and US studio, so a note dated July 21 read as July 20 right beside the
// July 21 in its own date input. The shared civil-date formatter pins the day
// and lets only the month NAME follow locale.
const formatDate = formatClinicalDate;

function parseAreas(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const t = raw.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

export function ClinicalNotesSection({
  clientId,
  variant = "full",
  sections,
  addAction,
  reviseAction,
  profileHref,
  printHref,
  drafts,
  draftActions,
  draftsUnavailable = false,
}: Props) {
  const compact = variant === "compact";
  return (
    <div className={compact ? "flex flex-col gap-4" : "flex flex-col gap-6"}>
      {draftsUnavailable && <NoteDraftsUnavailableNotice />}
      {(profileHref || printHref) && (
        <div className="flex items-center justify-end gap-4 text-xs">
          {printHref && (
            <a
              href={printHref}
              className="inline-flex items-center min-h-[44px] min-w-[44px] font-medium text-neutral-600 underline dark:text-neutral-300"
            >
              Print / export
            </a>
          )}
          {profileHref && compact && (
            <a
              href={profileHref}
              className="inline-flex items-center min-h-[44px] min-w-[44px] font-medium text-neutral-600 underline dark:text-neutral-300"
            >
              Open in profile
            </a>
          )}
        </div>
      )}
      {sections.map((section) => (
        <KindCard
          key={section.kind}
          clientId={clientId}
          section={section}
          compact={compact}
          addAction={addAction}
          reviseAction={reviseAction}
          drafts={drafts}
          draftActions={draftActions}
          draftsUnavailable={draftsUnavailable}
        />
      ))}
    </div>
  );
}

export type { DraftActions };
const NO_DRAFT_ACTIONS: DraftActions = {
  scope: "none",
  save: async () => ({ status: "error" }),
  discard: async () => ({ ok: false }),
};

type OpenForm =
  | { mode: "add" }
  | { mode: "revise"; note: ClinicalNoteWithAuthor }
  | null;

function KindCard({
  clientId,
  section,
  compact,
  addAction,
  reviseAction,
  drafts,
  draftActions,
  draftsUnavailable,
}: {
  clientId: string;
  section: ClinicalNoteSectionData;
  compact: boolean;
  addAction: ClinicalNoteAction;
  reviseAction: ClinicalNoteAction;
  drafts?: StoredNoteDraft[];
  draftActions?: DraftActions;
  draftsUnavailable: boolean;
}) {
  const [notes, setNotes] = useState<ClinicalNoteWithAuthor[]>(
    withDerivedSupersede(section.notes),
  );
  const [orphanGone, setOrphanGone] = useState<string[]>([]);
  // ONE busy flag for the whole card (Save, Discard, the older-note Discard): while it is set every draft control and input is disabled, so no
  // two operations can overlap and none can act on a state another one is about to change.
  const [busy, setBusy] = useState(false);
  const [confirmOrphan, setConfirmOrphan] = useState<StoredNoteDraft | null>(null);
  const [total, setTotal] = useState(section.total);
  // A saved draft re-opens its editor on load (refresh / coming back), so the latest text is there without pressing Save.
  const initialOpen = (): OpenForm => {
    const mine = (drafts ?? []).filter((d) => d.key.kind === section.kind);
    const fresh = mine.find((d) => d.key.target === "new");
    if (fresh) return { mode: "add" };
    // The derived list knows which notes already HAVE a revision: a draft of such a note reopens as "this note was revised", not as a plain restore.
    const derived = withDerivedSupersede(section.notes);
    const rev = mine.find((d) => derived.some((n) => n.id === d.key.target));
    const note = rev ? derived.find((n) => n.id === rev.key.target) : undefined;
    return note ? { mode: "revise", note } : null;
  };
  const [openForm, setOpenForm] = useState<OpenForm>(initialOpen);
  const [historyOpen, setHistoryOpen] = useState(!compact);
  const [notice, setNotice] = useState<string | null>(null);

  const latest = deriveLatest(notes);
  const areaEnabled = AREA_ENABLED_KINDS.includes(section.kind);
  // No loaded draft is ever silently invisible. A revision draft whose note is outside the loaded history window (or is an older note that has no Revise
  // button) would never reach an editor, so its text is shown here with Keep as new note and Discard. The old note is not fetched.
  const openTarget = openForm === null ? null : targetFor(section.kind, openForm.mode === "revise" ? openForm.note.id : null);
  const orphans = draftActions
    ? (drafts ?? []).filter(
        (d) =>
          d.key.kind === section.kind &&
          d.key.target !== "new" &&
          d.key.target !== openTarget &&
          !orphanGone.includes(d.key.target) &&
          (!notes.some((n) => n.id === d.key.target) || d.key.target !== latest?.id) &&
          // The registry is the ONLY owner once this tab has an entry: a draft this tab discarded or saved is gone, whatever the page-load list says.
          latestDraft(d.key, d, draftActions.scope) !== null,
      )
    : [];
  // A saved revision draft of the LATEST note has no panel (Revise current opens it), but while another form is open nothing says it exists: one fixed pointer line.
  const latestHasDraft =
    draftActions !== undefined &&
    openForm !== null &&
    latest !== null &&
    openTarget !== latest.id &&
    // The registry's CURRENT state decides (a draft discarded or settled in the Revise editor is gone), the page-load list only supplies the stored copy.
    (drafts ?? []).some(
      (d) => d.key.kind === section.kind && d.key.target === latest.id && latestDraft(d.key, d, draftActions.scope) !== null,
    ) &&
    !orphanGone.includes(latest.id);
  const shown = (d: StoredNoteDraft): NoteDraftFields => (draftActions ? latestDraft(d.key, d, draftActions.scope)?.fields ?? {} : {});
  async function discardOrphan(d: StoredNoteDraft) {
    if (!draftActions || busy) return;
    setNotice(null);
    setBusy(true);
    try {
      // Through the key's registry entry: busy on the ENTRY for the whole Discard (an editor remounted meanwhile stays read-only) and the entry's
      // CURRENT generation named at this moment, never the page-load copy `d.generation` (another tab may have ended it and this tab gone on as a new one).
      // On success the entry has already ended: the retained edits cannot live on in this tab.
      const ok = await discardKey(d.key, d, draftActions);
      if (ok) setOrphanGone((g) => [...g, d.key.target]);
      else setNotice(DRAFT_COPY.discardFailed);
    } catch {
      setNotice(DRAFT_COPY.discardFailed);
    } finally {
      setBusy(false);
    }
  }
  // History = every note except the current head, newest first.
  const history = sortNotes(notes).filter((n) => !latest || n.id !== latest.id);

  function handleSaved(note: ClientClinicalNote, authorName: string | null, savedTarget?: string) {
    setNotes((prev) => {
      // Merge the verified note in, labelled with the author the server
      // verified (the signed-in practitioner). Recompute supersede flags.
      const merged: ClinicalNoteWithAuthor[] = [
        ...prev.filter((n) => n.id !== note.id),
        { ...note, author_name: authorName, is_superseded: false },
      ];
      return withDerivedSupersede(merged);
    });
    setTotal((t) => t + 1);
    // A Save published by the registry closes only the editor of ITS draft; a different form the person opened since stays as it is.
    setOpenForm((cur) => (savedTarget === undefined || cur === null || targetFor(section.kind, cur.mode === "revise" ? cur.note.id : null) === savedTarget ? null : cur));
  }
  // A Save that finished is published through the registry (see publishSaved): this card applies it whichever mount started the Save, so a card
  // remounted by a tab switch while the Save was out learns the result instead of keeping an editor with the submitted text.
  const handleSavedRef = useRef(handleSaved);
  handleSavedRef.current = handleSaved;
  const scope = draftActions?.scope;
  useEffect(() => {
    if (!scope) return;
    return subscribeSaved(scope, clientId, section.kind, (e) => {
      if (e.key.kind !== section.kind) return;
      handleSavedRef.current(e.note as ClientClinicalNote, e.authorName, e.key.target);
    });
  }, [scope, clientId, section.kind]);

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800 md:p-5">
      <header className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
          {section.label}
        </h2>
        <p className="text-xs text-neutral-500">{section.description}</p>
      </header>

      {latest ? (
        <NoteBlock note={latest} areaEnabled={areaEnabled} current />
      ) : (
        <p className="rounded-md border border-dashed border-neutral-300 px-3 py-4 text-sm text-neutral-500 dark:border-neutral-700">
          No {section.label.toLowerCase()} recorded yet.
        </p>
      )}

      {openForm === null && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOpenForm({ mode: "add" })}
            disabled={busy}
            className="min-h-[44px] rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Add note
          </button>
          {latest && (
            <button
              type="button"
              onClick={() => setOpenForm({ mode: "revise", note: latest })}
              disabled={busy}
              className="min-h-[44px] rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-800 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-200"
            >
              Revise current
            </button>
          )}
        </div>
      )}

      {openForm !== null && (
        <NoteForm
          key={openForm.mode === "revise" ? openForm.note.id : "add"}
          clientId={clientId}
          kind={section.kind}
          placeholder={section.placeholder}
          areaEnabled={areaEnabled}
          mode={openForm.mode}
          revising={openForm.mode === "revise" ? openForm.note : null}
          action={openForm.mode === "revise" ? reviseAction : addAction}
          restored={(drafts ?? []).find((d) => d.key.kind === section.kind && d.key.target === targetFor(section.kind, openForm.mode === "revise" ? openForm.note.id : null)) ?? null}
          draftActions={draftActions}
          saveBlocked={draftsUnavailable}
          onSaved={handleSaved}
          onCancel={() => setOpenForm(null)}
          busy={busy}
          onBusy={setBusy}
        />
      )}

      {latestHasDraft && <p className="text-xs text-neutral-600 dark:text-neutral-400" data-testid="note-draft-latest-pointer">{DRAFT_COPY.latestDraftPointer}</p>}
      {orphans.map((d) => (
        <div key={d.key.target} className="rounded-md border border-neutral-300 p-3 text-xs" data-testid="note-draft-orphan">
          <p className="font-medium">{DRAFT_COPY.olderNote}</p>
          <pre className="whitespace-pre-wrap">{shown(d).body ?? ""}</pre>
          {areaEnabled && shown(d).areas && shown(d).areas!.length > 0 && <p>Areas: {shown(d).areas!.join(", ")}</p>}
          {shown(d).occurred_at && <p>Date: {shown(d).occurred_at}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className="min-h-[44px] px-2 font-medium underline" onClick={() => setConfirmOrphan(d)}>{DRAFT_COPY.discard}</button>
          </div>
        </div>
      ))}
      <ConfirmDialog
        open={confirmOrphan !== null}
        title={DRAFT_COPY.discardConfirmTitle}
        description={DRAFT_COPY.discardConfirmBody}
        confirmLabel="Discard"
        onConfirm={() => {
          const d = confirmOrphan;
          setConfirmOrphan(null);
          if (d) void discardOrphan(d);
        }}
        onCancel={() => setConfirmOrphan(null)}
      />
      {notice && (
        <p role="alert" className="text-xs text-red-700">
          {notice}
        </p>
      )}
      {history.length > 0 && (
        <div className="border-t border-neutral-100 pt-2 dark:border-neutral-900">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            aria-expanded={historyOpen}
            className="min-h-[36px] text-xs font-medium text-neutral-600 underline dark:text-neutral-400"
          >
            {historyOpen ? "Hide" : "Show"} history ({history.length}
            {total > notes.length ? " shown" : ""})
          </button>
          {historyOpen && (
            <ul className="mt-2 flex flex-col gap-3">
              {history.map((note) => (
                <li key={note.id}>
                  <NoteBlock note={note} areaEnabled={areaEnabled} />
                </li>
              ))}
              {total > notes.length && (
                <li className="text-[11px] text-neutral-500">
                  Showing the most recent {notes.length} of {total} entries.
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function NoteBlock({
  note,
  areaEnabled,
  current = false,
}: {
  note: ClinicalNoteWithAuthor;
  areaEnabled: boolean;
  current?: boolean;
}) {
  return (
    <article
      className={`rounded-md px-3 py-2.5 text-sm ${
        current
          ? "bg-neutral-50 dark:bg-neutral-900"
          : "border border-neutral-100 dark:border-neutral-900"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-medium text-neutral-800 dark:text-neutral-200">
          {formatDate(note.occurred_at)}
        </span>
        <span className="text-[11px] text-neutral-500">
          {authorLabel(note.author_name)}
          {note.supersedes_note_id ? " · revision" : ""}
          {note.is_superseded ? " · superseded" : ""}
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-neutral-800 dark:text-neutral-200">
        {note.body}
      </p>
      {areaEnabled && note.areas.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {note.areas.map((area) => (
            <span
              key={area}
              className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
            >
              {area}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

type FormState =
  | { status: "idle" }
  | { status: "error"; code: string; message: string };

const INITIAL_FORM_STATE: FormState = { status: "idle" };

function todayISODate(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60_000);
  return local.toISOString().slice(0, 10);
}

function NoteForm({
  clientId,
  kind,
  placeholder,
  areaEnabled,
  mode,
  revising,
  action,
  restored,
  draftActions,
  saveBlocked,
  onSaved,
  onCancel,
  busy,
  onBusy,
}: {
  /** The card's one busy flag: an operation (Save, Discard) is out, so every input and control is disabled. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
  restored: StoredNoteDraft | null;
  draftActions?: DraftActions;
  /** Drafts could not be read: no Save (button or Enter) may run, since its clear trigger would end a draft that was never shown. */
  saveBlocked: boolean;
  clientId: string;
  kind: ClinicalNoteKind;
  placeholder: string;
  areaEnabled: boolean;
  mode: "add" | "revise";
  revising: ClinicalNoteWithAuthor | null;
  action: ClinicalNoteAction;
  onSaved: (note: ClientClinicalNote, authorName: string | null) => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const draftKey: NoteDraftKey = { clientId, kind, target: targetFor(kind, mode === "revise" && revising ? revising.id : null) };
  // Start from the NEWEST text this tab knows (a draft held after a failed flush, or saved since the page loaded), else the page's stored draft.
  const [start] = useState(() => (draftActions ? latestDraft(draftKey, restored, draftActions.scope) : null));
  const [areasText, setAreasText] = useState(
    start?.fields.areas ? start.fields.areas.join(", ") : revising ? revising.areas.join(", ") : "",
  );
  const [body, setBody] = useState(start?.fields.body ?? (mode === "revise" && revising ? revising.body : ""));
  // The textarea stays UNCONTROLLED (defaultValue, as before): a controlled textarea mirrors its text into the DOM, which made the typed text
  // match page-level text queries before the save returned. A reset (discard, use theirs) remounts it with a new key.
  const [bodyInit, setBodyInit] = useState(body);
  const [bodyKey, setBodyKey] = useState(0);
  function resetBody(next: string) {
    setBody(next);
    setBodyInit(next);
    setBodyKey((k) => k + 1);
  }
  const [occurredAt, setOccurredAt] = useState(start?.fields.occurred_at ?? todayISODate());
  // A confirmed Discard of this key resets the fields, whichever mount started it (see subscribeDiscarded).
  const draft = useNoteDraft(draftKey, restored, draftActions ?? NO_DRAFT_ACTIONS, Boolean(draftActions), resetAfterDiscard);
  function resetAfterDiscard() {
    setRestoredAt(null);
    resetBody(mode === "revise" && revising ? revising.body : "");
    setAreasText(revising ? revising.areas.join(", ") : "");
    setOccurredAt(todayISODate());
  }
  // The note being revised already HAS a revision (written since this draft was): no draft of it can be saved again, so it is not autosaved and the
  // reopened editor says so, with Keep as new note, instead of presenting the text as a plain restore.
  // ...or the server said so (cleared at revision 0: another window saved a revision since this tab opened the note).
  // Locked by the card's busy flag OR by an operation an earlier mount of this editor left out on the key's registry entry (a tab switch mid-Save).
  const locked = busy || draft.opBusy;
  // Typed text no Save has recorded (the Reload in the drafts-unavailable notice asks before throwing it away).
  const unsavedId = useId();
  const startBody = mode === "revise" && revising ? revising.body : "";
  const startAreas = revising ? revising.areas.join(", ") : "";
  const hasUnsaved = body.trim() !== startBody.trim() || areasText.trim() !== startAreas.trim();
  useEffect(() => {
    setEditorUnsaved(unsavedId, hasUnsaved);
    return () => setEditorUnsaved(unsavedId, false);
  }, [unsavedId, hasUnsaved]);
  const revised = (mode === "revise" && Boolean(revising?.is_superseded)) || draft.state.targetRevised === true;
  const [restoredAt, setRestoredAt] = useState<string | null>(start && !start.unsaved ? start.savedAt : null);
  function applyTheirs(t: NoteDraftFields) {
    // Keep what the person typed visible until they dismiss it; adopt the other window's text.
    // EVERY field the person had (body, areas and date), not only the body: the panel promises their version stays available until dismissed.
    setYourVersion({ body, areas: areasText, occurredAt });
    if (t.body !== undefined) resetBody(t.body);
    // PRESENCE, not truthiness: the other window may have deliberately cleared a field ("" or no areas), and that clearing is adopted too.
    if (t.areas !== undefined) setAreasText(t.areas.join(", "));
    if (t.occurred_at !== undefined) setOccurredAt(t.occurred_at);
  }
  const [yourVersion, setYourVersion] = useState<{ body: string; areas: string; occurredAt: string } | null>(null);
  // The editor's CURRENT text, kept fresh every render, for the moment a failed Discard resumes (its closure is older than the typing).
  const currentFields = useRef<NoteDraftFields>({ body, areas: parseAreas(areasText), occurred_at: occurredAt });
  currentFields.current = { body, areas: parseAreas(areasText), occurred_at: occurredAt };
  function touch(next: { body?: string; areasText?: string; occurredAt?: string }) {
    // Locked while any operation is out (see the inputs): an edit that still arrives would reach the saver but not the submitted FormData, and the
    // settle that follows would delete it unseen. A revised note's draft is read-only: it is never autosaved.
    if (!draftActions || locked || revised) return;
    const fields: NoteDraftFields = {
      body: next.body ?? body,
      areas: parseAreas(next.areasText ?? areasText),
      occurred_at: next.occurredAt ?? occurredAt,
    };
    setRestoredAt(null);
    draft.change(fields);
  }
  const [state, formAction] = useActionState(
    async (_prev: FormState, formData: FormData): Promise<FormState> => {
      try {
        const result = await action(formData);
        if (result.ok) {
          draft.settle(); // the save already cleared the draft in its own transaction
          // With autosave on the result goes through the registry (every mounted card for this client and kind applies it once); with it off there
          // is no entry and the Save is applied directly.
          if (!draftActions || draft.reportSaved(result.note, result.author_name) === 0) onSaved(result.note, result.author_name);
          return { status: "idle" };
        }
        return { status: "error", code: result.code, message: result.error };
      } finally {
        draft.endOp();
        onBusy(false);
      }
    },
    INITIAL_FORM_STATE,
  );

  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (saveBlocked) {
          e.preventDefault();
          return;
        }
        draft.beginOp();
        onBusy(true);
      }}
      className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950"
    >
      <input type="hidden" name="client_id" value={clientId} />
      <input type="hidden" name="kind" value={kind} />
      {mode === "revise" && revising && (
        <input type="hidden" name="supersedes_note_id" value={revising.id} />
      )}
      {/* The draft lifecycle this Save ends: the SAME transaction turns exactly this draft into a text-free tombstone. Empty when autosave is off. */}
      <input type="hidden" name="draft_generation" value={draft.generation() ?? ""} />
      {areaEnabled && (
        <input
          type="hidden"
          name="areas"
          value={JSON.stringify(parseAreas(areasText))}
        />
      )}

      <div className="flex flex-col gap-1">
        <label className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
          {mode === "revise" ? "Revised note" : "New note"}
        </label>
        <textarea
          name="body"
          key={bodyKey}
          readOnly={locked || revised}
          defaultValue={bodyInit}
          onChange={(e) => {
            setBody(e.target.value);
            touch({ body: e.target.value });
          }}
          rows={5}
          required
          maxLength={20000}
          placeholder={placeholder}
          autoFocus
          className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-base outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        />
      </div>

      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            Date
          </span>
          <input
            type="date"
            name="occurred_at"
            readOnly={locked || revised}
            value={occurredAt}
            onChange={(e) => {
              setOccurredAt(e.target.value);
              touch({ occurredAt: e.target.value });
            }}
            className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
          />
        </label>
        {areaEnabled && (
          <label className="flex flex-1 flex-col gap-1">
            <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
              Areas (optional, comma-separated)
            </span>
            <input
              type="text"
              readOnly={locked || revised}
              value={areasText}
              onChange={(e) => {
                setAreasText(e.target.value);
                touch({ areasText: e.target.value });
              }}
              placeholder="e.g. chin, upper lip"
              className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-base outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
            />
          </label>
        )}
      </div>

      {yourVersion !== null && (
        <div className="rounded-md border border-neutral-300 p-2 text-xs" data-testid="note-draft-your-version">
          <p className="font-medium">Your version (not saved in the draft)</p>
          <pre className="whitespace-pre-wrap">{yourVersion.body}</pre>
          {areaEnabled && yourVersion.areas.trim() !== "" && <p data-testid="note-draft-your-version-areas">Areas: {yourVersion.areas}</p>}
          <p data-testid="note-draft-your-version-date">Date: {yourVersion.occurredAt}</p>
          <button type="button" onClick={() => setYourVersion(null)} className="min-h-[44px] underline">Dismiss</button>
        </div>
      )}
      {draftActions && (
        <NoteDraftStatus
          state={draft.state}
          restoredAt={restoredAt}
          onRetry={draft.retry}
          onKeepMine={draft.keepMine}
          revised={revised}
          onKeepAsNew={draft.keepAsNew}
          onUseTheirs={() => {
            const t = draft.useTheirs();
            if (t) applyTheirs(t);
          }}
          discardFailed={draft.discardFailed}
          busy={locked} // an operation is out: every action here is disabled
          onDiscard={async () => {
            onBusy(true);
            const ok = await draft.discard().finally(() => onBusy(false));
            if (!ok) {
              // Failed: the editor stays exactly as it was and the status says so. Text that reached the body in the one frame before the lock
              // rendered never reached the saver (edits are ignored while a Discard is out): hand the CURRENT text over now, so it is sent and the
              // unload guard knows about it.
              const cur = currentFields.current;
              if (!revised && JSON.stringify(cur) !== JSON.stringify(draft.latest())) draft.change(cur);
              return;
            }
            // The reset itself ran when the registry published the confirmed Discard (resetAfterDiscard), for this editor and any replacement.
          }}
        />
      )}

      {mode === "revise" && (
        <p className="text-[11px] text-neutral-500">
          Saving records a new dated revision. The current note is kept in
          history, nothing is overwritten.
        </p>
      )}

      {state.status === "error" && (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
        >
          <span>{state.message}</span>
          {(state.code === "stale_revision" || state.code === "draft_ended") && (
            <button
              type="button"
              onClick={() => router.refresh()}
              className="self-start font-medium underline"
            >
              Reload latest
            </button>
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={locked} // closing the editor mid-operation would let its completion act on a reopened editor
          className="min-h-[44px] rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300"
        >
          Cancel
        </button>
        <SaveButton mode={mode} busy={locked} blocked={saveBlocked} />
      </div>
    </form>
  );
}

function SaveButton({ mode, busy, blocked }: { mode: "add" | "revise"; busy: boolean; blocked: boolean }) {
  const { pending: submitting } = useFormStatus();
  const pending = submitting || busy;
  return (
    <button
      type="submit"
      disabled={pending || blocked} // blocked: drafts could not be read, so the label stays "Save note" and the button cannot run
      className="min-h-[44px] rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
    >
      {pending
        ? "Saving…"
        : mode === "revise"
          ? "Save revision"
          : "Save note"}
    </button>
  );
}
