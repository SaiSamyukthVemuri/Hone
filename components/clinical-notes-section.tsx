"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { displayArea } from "@/lib/sessions/display-area";
import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNoteDraft } from "@/lib/note-drafts/use-note-draft";
import { useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";
import { discardKey, latestDraft, subscribeSaved, type DraftActions } from "@/lib/note-drafts/draft-registry";
import { NoteDraftStatus, NoteDraftsUnavailableNotice } from "@/components/note-draft-status";
import { DRAFT_COPY, targetFor, type NoteDraftFields, type NoteDraftKey, type StoredNoteDraft } from "@/lib/note-drafts/types";
import { useFormStatus } from "react-dom";
import { unstable_rethrow, useRouter } from "next/navigation";
import { actionFailureMessage } from "@/lib/actions/action-result";
import { draftSavedElsewhere } from "@/lib/note-drafts/saved-elsewhere";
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
  profileHref?: string;
  printHref?: string;
  autoOpenAdd?: ClinicalNoteKind;
  lead?: Partial<Record<ClinicalNoteKind, ReactNode>>;
  drafts?: StoredNoteDraft[];
  draftActions?: DraftActions;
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
  autoOpenAdd,
  lead,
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
          autoOpenAdd={autoOpenAdd === section.kind}
          lead={lead?.[section.kind]}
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
  autoOpenAdd = false,
  lead,
}: {
  autoOpenAdd?: boolean;
  lead?: ReactNode;
  clientId: string;
  section: ClinicalNoteSectionData;
  compact: boolean;
  addAction: ClinicalNoteAction;
  reviseAction: ClinicalNoteAction;
  drafts?: StoredNoteDraft[];
  draftActions?: DraftActions;
}) {
  const [notes, setNotes] = useState<ClinicalNoteWithAuthor[]>(
    withDerivedSupersede(section.notes),
  );
  const [orphanGone, setOrphanGone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmOrphan, setConfirmOrphan] = useState<StoredNoteDraft | null>(null);
  const [total, setTotal] = useState(section.total);
  const knownNoteIds = useRef(new Set(section.notes.map(note => note.id)));
  const initialOpen = (): OpenForm => {
    const mine = (drafts ?? []).filter((d) => d.key.kind === section.kind);
    const fresh = mine.find((d) => d.key.target === "new");
    if (fresh) return { mode: "add" };
    const derived = withDerivedSupersede(section.notes);
    const rev = mine.find((d) => derived.some((n) => n.id === d.key.target));
    const note = rev ? derived.find((n) => n.id === rev.key.target) : undefined;
    if (note) return { mode: "revise", note };
    return autoOpenAdd ? { mode: "add" } : null;
  };
  const [openForm, setOpenForm] = useState<OpenForm>(initialOpen);
  useEffect(() => {
    if (!autoOpenAdd) return;
    setOpenForm((cur) => cur ?? { mode: "add" });
    document.getElementById(`clinical-notes-${section.kind}`)?.scrollIntoView({ block: "start" });
  }, [autoOpenAdd, section.kind]);
  const router = useRouter();
  function releaseAutoOpen() {
    if (!autoOpenAdd || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("note")) return;
    url.searchParams.delete("note");
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }
  const [historyOpen, setHistoryOpen] = useState(!compact);
  const [notice, setNotice] = useState<string | null>(null);

  const latest = deriveLatest(notes);
  const areaEnabled = AREA_ENABLED_KINDS.includes(section.kind);
  const openTarget = openForm === null ? null : targetFor(section.kind, openForm.mode === "revise" ? openForm.note.id : null);
  const orphans = draftActions
    ? (drafts ?? []).filter(
        (d) =>
          d.key.kind === section.kind &&
          d.key.target !== "new" &&
          d.key.target !== openTarget &&
          !orphanGone.includes(d.key.target) &&
          (!notes.some((n) => n.id === d.key.target) || d.key.target !== latest?.id) &&
          latestDraft(d.key, d, draftActions.scope) !== null,
      )
    : [];
  const latestHasDraft =
    draftActions !== undefined &&
    openForm !== null &&
    latest !== null &&
    openTarget !== latest.id &&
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
      const ok = await discardKey(d.key, d, draftActions);
      if (ok) setOrphanGone((g) => [...g, d.key.target]);
      else setNotice(DRAFT_COPY.discardFailed);
    } catch {
      setNotice(DRAFT_COPY.discardFailed);
    } finally {
      setBusy(false);
    }
  }
  const history = sortNotes(notes).filter((n) => !latest || n.id !== latest.id);

  function handleSaved(note: ClientClinicalNote, authorName: string | null, savedTarget?: string) {
    // A repeated receipt can arrive after the next editor has opened.
    if (knownNoteIds.current.has(note.id)) return;
    knownNoteIds.current.add(note.id);
    setNotes((prev) => {
      const merged: ClinicalNoteWithAuthor[] = [
        ...prev.filter((n) => n.id !== note.id),
        { ...note, author_name: authorName, is_superseded: false },
      ];
      return withDerivedSupersede(merged);
    });
    setTotal((t) => t + 1);
    setOpenForm((cur) => (savedTarget === undefined || cur === null || targetFor(section.kind, cur.mode === "revise" ? cur.note.id : null) === savedTarget ? null : cur));
    releaseAutoOpen();
  }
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
    <section id={`clinical-notes-${section.kind}`} className="flex scroll-mt-32 flex-col gap-3 rounded-lg border border-line bg-surface p-4 md:px-5 md:py-[18px]">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-lg font-semibold tracking-tight text-fg">
            {section.label}
          </h2>
          <p className="text-xs text-neutral-500">{section.description}</p>
        </div>
        {openForm === null && (
          <button
            type="button"
            onClick={() => setOpenForm({ mode: "add" })}
            disabled={busy}
            className={cx(buttonClasses({ variant: "secondary", size: "sm" }), "shrink-0")}
          >
            Add note
          </button>
        )}
      </header>

      {lead}

      {latest ? (
        <NoteBlock note={latest} areaEnabled={areaEnabled} current />
      ) : (
        <p className="text-[13px] text-fg-muted">
          No {section.label.toLowerCase()} recorded yet.
        </p>
      )}

      {openForm === null && latest && (
        <div className="flex flex-wrap items-center gap-2">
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
          sectionNotes={notes}
          onSaved={handleSaved}
          onCancel={() => {
            setOpenForm(null);
            releaseAutoOpen();
          }}
          busy={busy}
          onBusy={setBusy}
        />
      )}

      {latestHasDraft && <p className="text-xs text-neutral-600 dark:text-neutral-400" data-testid="note-draft-latest-pointer">{DRAFT_COPY.latestDraftPointer}</p>}
      {orphans.map((d) => (
        <div key={d.key.target} className="rounded-md border border-neutral-300 p-3 text-xs" data-testid="note-draft-orphan">
          <p className="font-medium">{DRAFT_COPY.olderNote}</p>
          <pre className="whitespace-pre-wrap">{shown(d).body ?? ""}</pre>
          {areaEnabled && shown(d).areas && shown(d).areas!.length > 0 && <p>Areas: {shown(d).areas!.map(displayArea).join(", ")}</p>}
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
              {displayArea(area)}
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
  sectionNotes,
  onSaved,
  onCancel,
  busy,
  onBusy,
}: {
  busy: boolean;
  onBusy: (busy: boolean) => void;
  restored: StoredNoteDraft | null;
  draftActions?: DraftActions;
  sectionNotes: ClinicalNoteWithAuthor[];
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
  const [start] = useState(() => (draftActions ? latestDraft(draftKey, restored, draftActions.scope) : null));
  const [areasText, setAreasText] = useState(
    start?.fields.areas ? start.fields.areas.join(", ") : revising ? revising.areas.join(", ") : "",
  );
  const [body, setBody] = useState(start?.fields.body ?? (mode === "revise" && revising ? revising.body : ""));
  const [startDate] = useState(todayISODate);
  const [occurredAt, setOccurredAt] = useState(start?.fields.occurred_at ?? startDate);
  const draft = useNoteDraft(draftKey, restored, draftActions ?? NO_DRAFT_ACTIONS, Boolean(draftActions), resetAfterDiscard);
  function resetAfterDiscard() {
    setRestoredAt(null);
    setBody(mode === "revise" && revising ? revising.body : "");
    setAreasText(revising ? revising.areas.join(", ") : "");
    setOccurredAt(startDate);
  }
  const locked = busy || draft.opBusy;
  const revised = (mode === "revise" && Boolean(revising?.is_superseded)) || draft.state.targetRevised === true;
  const [restoredAt, setRestoredAt] = useState<string | null>(start && !start.unsaved ? start.savedAt : null);
  const savedElsewhere = restoredAt && start ? draftSavedElsewhere({ fields: start.fields, savedAt: restoredAt }, sectionNotes, areaEnabled) : null;
  function applyTheirs(t: NoteDraftFields) {
    setYourVersion({ body, areas: areasText, occurredAt });
    if (t.body !== undefined) setBody(t.body);
    if (t.areas !== undefined) setAreasText(t.areas.join(", "));
    if (t.occurred_at !== undefined) setOccurredAt(t.occurred_at);
  }
  const bodyId = useId();
  const [yourVersion, setYourVersion] = useState<{ body: string; areas: string; occurredAt: string } | null>(null);
  const currentFields = useRef<NoteDraftFields>({ body, areas: parseAreas(areasText), occurred_at: occurredAt });
  currentFields.current = { body, areas: parseAreas(areasText), occurred_at: occurredAt };
  function touch(next: { body?: string; areasText?: string; occurredAt?: string }) {
    if (!draftActions || locked || revised) return;
    const fields: NoteDraftFields = {
      body: next.body ?? body,
      areas: parseAreas(next.areasText ?? areasText),
      occurred_at: next.occurredAt ?? occurredAt,
    };
    setRestoredAt(null);
    draft.change(fields);
  }
  const formRef = useRef<HTMLFormElement>(null);
  const startBody = mode === "revise" && revising ? revising.body : "";
  const startAreas = revising ? revising.areas.join(", ") : "";
  const typed = body !== startBody || areasText !== startAreas || occurredAt !== startDate;
  useRegisterVisitSaver(`clinical-note-${draftKey.kind}-${draftKey.target}`, "Consultation and skin/hair notes", formRef, () => {
    if (!typed && !locked) return Promise.resolve<SaveOutcome>({ status: "nothing" });
    return Promise.resolve<SaveOutcome>({ status: "held", message: "This note is not saved yet. Save it or cancel it first." });
  });
  // The form unmounts on success. A submit already queued by React must
  // keep this form's key, even if it runs after the first response.
  const beginSubmission = useSubmissionId();
  const [state, formAction] = useActionState(
    async (_prev: FormState, formData: FormData): Promise<FormState> => {
      try {
        beginSubmission(formData);
        const result = await action(formData);
        if (result.ok) {
          draft.settle();
          if (!draftActions || draft.reportSaved(result.note, result.author_name) === 0) onSaved(result.note, result.author_name);
          return { status: "idle" };
        }
        return { status: "error", code: result.code, message: result.error };
      } catch (error) {
        unstable_rethrow(error);
        return { status: "error", code: "unknown", message: actionFailureMessage(error, "The note did not save. Your text is still here. Check your connection and that you are signed in, then try again.") };
      } finally {
        draft.endOp();
        onBusy(false);
      }
    },
    INITIAL_FORM_STATE,
  );

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={() => {
        draft.beginOp();
        onBusy(true);
      }}
      className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950"
    >
      <ChartLeaveGuard dirty={typed && !draftActions} />
      <input type="hidden" name="client_id" value={clientId} />
      <input type="hidden" name="kind" value={kind} />
      {mode === "revise" && revising && (
        <input type="hidden" name="supersedes_note_id" value={revising.id} />
      )}
      <input type="hidden" name="draft_generation" value={draft.generation() ?? ""} />
      {areaEnabled && (
        <input
          type="hidden"
          name="areas"
          value={JSON.stringify(parseAreas(areasText))}
        />
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={bodyId} className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
          {mode === "revise" ? "Revised note" : "New note"}
        </label>
        <textarea
          id={bodyId}
          name="body"
          readOnly={locked || revised}
          value={body}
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
          savedElsewhere={savedElsewhere}
          onRetry={draft.retry}
          onKeepMine={draft.keepMine}
          revised={revised}
          onKeepAsNew={draft.keepAsNew}
          onUseTheirs={() => {
            const t = draft.useTheirs();
            if (t) applyTheirs(t);
          }}
          discardFailed={draft.discardFailed}
          busy={locked}
          onDiscard={async () => {
            onBusy(true);
            const ok = await draft.discard().finally(() => onBusy(false));
            if (!ok) {
              const cur = currentFields.current;
              if (!revised && JSON.stringify(cur) !== JSON.stringify(draft.latest())) draft.change(cur);
              return;
            }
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
          disabled={locked}
          className="min-h-[44px] rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300"
        >
          Cancel
        </button>
        <SaveButton mode={mode} busy={locked} />
      </div>
    </form>
  );
}

function SaveButton({ mode, busy }: { mode: "add" | "revise"; busy: boolean }) {
  const { pending: submitting } = useFormStatus();
  const pending = submitting || busy;
  return (
    <button
      type="submit"
      disabled={pending}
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
