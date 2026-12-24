export type TodayIntake = "reviewed" | "submitted" | "in_progress" | "none";
export type TodayCharting = "needs" | "started" | "charted" | "none";

export function todayChartingState(
  linked: { hasChartedArea: boolean } | null,
  status: string,
): TodayCharting {
  if (linked?.hasChartedArea) return "charted";
  if (status === "completed") return "needs";
  return linked ? "started" : "none";
}

export type TodayPriority = 1 | 2 | 3 | 4 | 5 | 6;

export type TodayWorkflowInput = {
  appointmentId: string;
  clientId: string;
  clientName: string;
  timeLabel: string;
  status: string;
  serviceName: string | null;
  unavailable: boolean;
  hasHistory: boolean;
  nextVisitNote: string | null;
  cautionNote: string | null;
  cautionNotes?: ReadonlyArray<string>;
  setupLine: string | null;
  notesSourceLabel?: string | null;
  setupSourceLabel?: string | null;
  reminders: ReadonlyArray<string>;
  intake: TodayIntake;
  charting: TodayCharting;
};

export type TodayWorkflowItem = {
  id: string;
  appointmentId: string;
  clientId: string;
  clientName: string;
  timeLabel: string;
  status: string;
  serviceName: string | null;

  unavailable: boolean;
  hasHistory: boolean;
  remember: string | null;
  caution: string | null;
  cautions: string[];
  setup: string | null;
  notesSourceLabel: string | null;
  setupSourceLabel: string | null;
  missingRecords: string[];

  intake: TodayIntake;
  charting: TodayCharting;

  priority: TodayPriority;
};

export type TodayWorkflow = {
  items: TodayWorkflowItem[];
  hasItems: boolean;
};

const UPCOMING_EXCLUDED = new Set(["completed", "no_show", "cancelled"]);

export function shortenReminder(reminder: string): string {
  const r = reminder.toLowerCase();
  if (r.includes("probe lot")) return "Probe lot missing";
  if (r.includes("aftercare")) return "Aftercare not marked";
  if (r.includes("treatment area not recorded")) {
    return "Treatment area not recorded";
  }
  if (r.includes("date of birth")) return "Date of birth missing from record";
  if (r.includes("phone")) return "Phone missing from record";
  if (r.includes("address")) return "Address missing from record";
  return reminder;
}

function priorityFor(input: TodayWorkflowInput): TodayPriority {
  const upcoming = !UPCOMING_EXCLUDED.has(input.status);
  if (upcoming && (input.nextVisitNote?.trim() || input.cautionNote?.trim())) {
    return 1;
  }
  if (upcoming && input.intake !== "reviewed") return 2;
  if (input.charting === "needs") return 3;
  if (input.reminders.length > 0) return 4;
  if (!input.hasHistory) return 5;
  return 6;
}

function trimmedOrNull(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v === "" ? null : v;
}

function distinctCautions(first: string | null, all: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = [];
  for (const c of [first, ...(all ?? [])]) {
    const t = trimmedOrNull(c);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function buildItem(input: TodayWorkflowInput): TodayWorkflowItem {
  const caution = trimmedOrNull(input.cautionNote);
  const cautions = distinctCautions(caution, input.cautionNotes);
  const remember = trimmedOrNull(input.nextVisitNote);

  const setup = input.hasHistory ? trimmedOrNull(input.setupLine) : null;

  const seen = new Set<string>();
  const missingRecords: string[] = [];
  for (const r of input.reminders) {
    const short = shortenReminder(r);
    if (seen.has(short)) continue;
    seen.add(short);
    missingRecords.push(short);
  }

  return {
    id: input.appointmentId,
    appointmentId: input.appointmentId,
    clientId: input.clientId,
    clientName: input.clientName,
    timeLabel: input.timeLabel,
    status: input.status,
    serviceName: input.serviceName,
    unavailable: input.unavailable,
    hasHistory: input.hasHistory,
    remember,
    caution,
    cautions,
    setup,
    notesSourceLabel: input.hasHistory && (remember || caution) ? trimmedOrNull(input.notesSourceLabel) : null,
    setupSourceLabel: setup ? trimmedOrNull(input.setupSourceLabel) : null,
    missingRecords,
    intake: input.intake,
    charting: input.charting,
    priority: priorityFor(input),
  };
}

export function buildTodayWorkflow(
  inputs: ReadonlyArray<TodayWorkflowInput>,
): TodayWorkflow {
  const items = inputs.map(buildItem);
  return { items, hasItems: items.length > 0 };
}

export function todayWorkflowByAppointment(
  workflow: TodayWorkflow,
): ReadonlyMap<string, TodayWorkflowItem> {
  return new Map(workflow.items.map((i) => [i.appointmentId, i]));
}
