/**
 * GOLDEN SPEC: a new client completes the intake wizard and the practitioner reviews it.
 *
 * Models (supabase/migrations, lib/intake, app/(app)/clients/[id]/intake/actions.ts):
 *   0015 client_intake_forms_status_check ......... the status domain; current_step between 1 and 5
 *   0243 write_intake_revision .................... the ONLY writer of answers/step/status/submitted_at: save | submit | handoff,
 *                                                   in_progress only ('terminal'), revision compare-and-set ('conflict'),
 *                                                   not deleted ('not_available'), submit/handoff only at step 5
 *   0243/0248 advance_intake_revision ............. every UPDATE bumps revision; protected columns need the governed writer
 *   0162 enforce_intake_terminal_immutability ..... -> reviewed only from submitted with submitted_at; reviewed never returns;
 *                                                   submitted/reviewed answers and submitted_at are frozen
 *   0340 enforce_intake_terminal_visibility ....... a submitted/reviewed row cannot be hidden by a JWT caller (repo state;
 *                                                   the file is marked NOT APPLIED on production)
 *   markIntakeReviewedAction ...................... update ... where status = 'submitted' and submitted_at is not null
 *   saveIntakeNotesAction / stampIntakeLinkIssued . non-protected updates: they still bump the revision
 *   ensureIntakeForClient ......................... reuse the latest live in_progress row, refuse when latest is terminal, else insert
 *   createIntakeRequestForClient (reissue) ........ ALWAYS inserts a new in_progress row, never touches existing rows
 *
 * One client, at most two intake rows, two writers (the client's token tab and the practitioner's assisted tab), each
 * holding the revision and answers it last loaded. Answers are identified by the write that produced them.
 */
import type { Machine } from "../machine";

export const STATUSES = ["in_progress", "submitted", "reviewed"] as const;
export type Status = (typeof STATUSES)[number];
export const OPERATIONS = ["save", "submit", "handoff"] as const;
export type Operation = (typeof OPERATIONS)[number];
/** Operations the SQL accepts only at the last step. */
export const FINAL_STEP = 5;
export const FINAL_STEP_OPERATIONS: Operation[] = ["submit", "handoff"];
/** write_intake_revision outcomes the model produces ('invalid_request' needs malformed input the model never sends). */
export const WRITE_OUTCOMES = ["saved", "submitted", "terminal", "conflict", "not_available"] as const;
export type WriteOutcome = (typeof WRITE_OUTCOMES)[number];

const MAX_FORMS = 2;
const MAX_WRITES = 2;
const MAX_REV = 3;
/** Non-protected updates (notes, link re-stamp) per run: one is enough to make a loaded tab stale. */
const MAX_TOUCHES = 1;
const STEPS = [1, FINAL_STEP];

export interface Form {
  status: Status;
  revision: number;
  step: number;
  /** id of the write that produced the current answers (0 = the empty default) */
  answers: number;
  /** the answers this row held just before the current write, and the answers that writer had loaded */
  prev: number;
  base: number;
  submittedAt: boolean;
  reviewedBy: boolean;
  deleted: boolean;
  /** history, recorded once at submit: what the clinical record froze */
  frozen: { answers: number; step: number } | null;
}
export interface Tab {
  form: number | null;
  revision: number;
  answers: number;
}
export interface World {
  forms: Form[];
  tabs: Tab[];
  writes: number;
  /** history: how many rows were ever submitted */
  submittedEver: number;
  touches: number;
}

const fresh = (): Form => ({ status: "in_progress", revision: 0, step: 1, answers: 0, prev: 0, base: 0, submittedAt: false, reviewedBy: false, deleted: false, frozen: null });
const setForm = (w: World, i: number, patch: Partial<Form>): World => ({ ...w, forms: w.forms.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
const setTab = (w: World, t: number, tab: Tab): World => ({ ...w, tabs: w.tabs.map((x, j) => (j === t ? tab : x)) });

export interface WriteGuards {
  deleted: boolean;
  status: boolean;
  cas: boolean;
  finalStep: boolean;
}
export const GUARDS: WriteGuards = { deleted: true, status: true, cas: true, finalStep: true };

/** write_intake_revision (0243) called by tab `t` for the row it loaded. `world` is null when nothing changed. */
export function write(w: World, t: number, op: Operation, step: number, g: WriteGuards = GUARDS): { outcome: WriteOutcome | "invalid_request"; world: World | null } {
  const tab = w.tabs[t];
  if (tab.form === null) return { outcome: "not_available", world: null };
  if (g.finalStep && FINAL_STEP_OPERATIONS.includes(op) && step !== FINAL_STEP) return { outcome: "invalid_request", world: null };
  const f = w.forms[tab.form];
  if (g.deleted && f.deleted) return { outcome: "not_available", world: null };
  if (g.status && f.status !== "in_progress") return { outcome: "terminal", world: null };
  if (g.cas && f.revision !== tab.revision) return { outcome: "conflict", world: null };
  if (w.writes >= MAX_WRITES || f.revision >= MAX_REV) return { outcome: "conflict", world: null }; // bound only
  const id = w.writes + 1;
  const submit = op === "submit";
  const patch: Partial<Form> = { answers: id, prev: f.answers, base: tab.answers, step, revision: f.revision + 1 };
  if (submit) Object.assign(patch, { status: "submitted", submittedAt: true, frozen: { answers: id, step } });
  let next = setForm({ ...w, writes: id, submittedEver: w.submittedEver + (submit ? 1 : 0) }, tab.form, patch);
  next = setTab(next, t, { form: tab.form, revision: f.revision + 1, answers: id });
  return { outcome: submit ? "submitted" : "saved", world: next };
}

const writeAction = (op: Operation, steps: number[]) => ({
  name: op,
  next: (w: World) => w.tabs.flatMap((_, t) => steps.flatMap((s) => write(w, t, op, s).world ?? [])),
});

/** markIntakeReviewedAction: the guarded UPDATE plus the 0162 trigger (an active reviewer in the row's studio is assumed). */
export function review(w: World, i: number): World | null {
  const f = w.forms[i];
  if (f.deleted || f.status !== "submitted" || !f.submittedAt || f.revision >= MAX_REV) return null;
  return setForm(w, i, { status: "reviewed", reviewedBy: true, revision: f.revision + 1 });
}

/** createIntakeRequestForClient: append, never touch existing rows. */
export const reissue = (w: World): World | null => (w.forms.length >= MAX_FORMS ? null : { ...w, forms: [...w.forms, fresh()] });

export const intakeModel: Machine<World> = {
  name: "intake",
  init: [{ forms: [], tabs: [{ form: null, revision: 0, answers: 0 }, { form: null, revision: 0, answers: 0 }], writes: 0, submittedEver: 0, touches: 0 }],
  actions: [
    {
      name: "ensure",
      next: (w) => {
        const live = w.forms.filter((f) => !f.deleted);
        return live.length === 0 ? [reissue(w)].flatMap((x) => x ?? []) : []; // latest live in_progress -> reuse; latest terminal -> no link
      },
    },
    { name: "reissue", next: (w) => [reissue(w)].flatMap((x) => x ?? []) },
    {
      // The token page / assisted page load: only a live in_progress row is offered for editing.
      name: "load",
      next: (w) => w.tabs.flatMap((_, t) => w.forms.flatMap((f, i) => (!f.deleted && f.status === "in_progress" ? [setTab(w, t, { form: i, revision: f.revision, answers: f.answers })] : []))),
    },
    writeAction("save", STEPS),
    writeAction("handoff", [FINAL_STEP]),
    writeAction("submit", [FINAL_STEP]),
    { name: "review", next: (w) => w.forms.flatMap((_, i) => review(w, i) ?? []) },
    {
      // Notes edit or link re-stamp: no protected column, but advance_intake_revision still bumps the revision.
      name: "touch",
      next: (w) => (w.touches >= MAX_TOUCHES ? [] : w.forms.flatMap((f, i) => (!f.deleted && f.revision < MAX_REV ? [setForm({ ...w, touches: w.touches + 1 }, i, { revision: f.revision + 1 })] : []))),
    },
    {
      // A member's deleted_at write: allowed on an in_progress row only (0340).
      name: "toggleDeleted",
      next: (w) => w.forms.flatMap((f, i) => (f.status === "in_progress" && f.revision < MAX_REV ? [setForm(w, i, { deleted: !f.deleted, revision: f.revision + 1 })] : [])),
    },
  ],
  invariants: [
    { name: "StatusInDomain", holds: (w) => w.forms.every((f) => (STATUSES as readonly string[]).includes(f.status)) },
    { name: "ReviewedOnlyAfterSubmit", holds: (w) => w.forms.every((f) => (f.status === "reviewed") === f.reviewedBy && (f.status !== "reviewed" || f.submittedAt)) },
    { name: "SubmittedAtFinalStep", holds: (w) => w.forms.every((f) => f.status === "in_progress" || f.step === FINAL_STEP) },
    { name: "TerminalFrozen", holds: (w) => w.forms.every((f) => f.status === "in_progress" || (f.frozen !== null && f.answers === f.frozen.answers && f.step === f.frozen.step)) },
    { name: "NeverReturnsToDraft", holds: (w) => w.forms.every((f) => (f.frozen === null) === (f.status === "in_progress") && f.submittedAt === (f.frozen !== null)) },
    { name: "NoLostUpdate", holds: (w) => w.forms.every((f) => f.base === f.prev) },
    { name: "TerminalStaysVisible", holds: (w) => w.forms.every((f) => f.frozen === null || !f.deleted) },
    { name: "TerminalRowsPreserved", holds: (w) => w.forms.filter((f) => f.frozen !== null).length === w.submittedEver },
  ],
};

export const statusesOf = (w: World): string[] => w.forms.map((f) => f.status);
