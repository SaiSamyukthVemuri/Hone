import { questionnaireForRow } from "@/lib/intake/questionnaire";
import { PRACTITIONER_ASSISTED_ENTRY } from "@/lib/intake/entry-provenance";
import { INTAKE_STEPS } from "@/lib/intake/questions";

export type IntakeExportSource = {
  id: string;
  client_id: string;
  status: string;
  current_step: number;
  responses: unknown;
  questionnaire_snapshot: unknown;
  started_at: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  practitioner_notes: string | null;
  requested_at: string | null;
  revision: string | number;
  created_at: string;
  updated_at: string;
};

export const INTAKE_LEGACY_VERSION = "legacy";
export const INTAKE_UNVERSIONED = "unversioned";
export const INTAKE_QUESTIONNAIRES_MANIFEST_KEY = "intake_questionnaires";

const LEGACY_NOTE =
  "Intakes marked legacy were issued before Hone pinned the questionnaire to each intake. These steps are the legacy questionnaire as Hone renders it today, not a pinned copy of what the client saw; wording may have changed since the intake was answered.";

type Snapshot = {
  catalogue_version?: unknown;
  content_digest?: unknown;
  schema_version?: unknown;
  catalogue?: { steps?: unknown };
};

function asSnapshot(value: unknown): Snapshot | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Snapshot) : null;
}

export function questionnaireVersionOf(snapshot: unknown): string {
  if (snapshot === null || snapshot === undefined) return INTAKE_LEGACY_VERSION;
  const version = asSnapshot(snapshot)?.catalogue_version;
  return typeof version === "string" && version.length > 0 ? version : INTAKE_UNVERSIONED;
}

export function buildIntakeExportRows(
  rows: ReadonlyArray<IntakeExportSource>,
): Record<string, unknown>[] {
  return rows.map(({ questionnaire_snapshot, responses, ...rest }) => {
    const answers = responses !== null && typeof responses === "object" && !Array.isArray(responses)
      ? { ...(responses as Record<string, unknown>) }
      : responses;
    const assisted = answers !== null && typeof answers === "object" && Object.hasOwn(answers, PRACTITIONER_ASSISTED_ENTRY.id);
    if (assisted) delete (answers as Record<string, unknown>)[PRACTITIONER_ASSISTED_ENTRY.id];
    return {
      ...rest,
      responses: answers,
      practitioner_assisted: assisted,
      questionnaire_version: questionnaireVersionOf(questionnaire_snapshot),
    };
  });
}

export type IntakeQuestionnaireEntry = {
  questionnaire_version: string;
  pinned: boolean;
  schema_version: unknown;
  content_digest: unknown;
  steps: unknown;
  note?: string;
};

export function buildIntakeQuestionnaireCatalogue(rows: ReadonlyArray<IntakeExportSource>): {
  description: string;
  questionnaires: IntakeQuestionnaireEntry[];
} {
  const byVersion = new Map<string, IntakeQuestionnaireEntry>();
  let needsLegacy = false;
  for (const row of rows) {
    const version = questionnaireVersionOf(row.questionnaire_snapshot);
    if (version === INTAKE_LEGACY_VERSION) {
      needsLegacy = true;
      continue;
    }
    if (byVersion.has(version)) continue;
    const snapshot = asSnapshot(row.questionnaire_snapshot);
    byVersion.set(version, {
      questionnaire_version: version,
      pinned: true,
      schema_version: snapshot?.schema_version ?? null,
      content_digest: snapshot?.content_digest ?? null,
      steps: (snapshot?.schema_version === 2 && version.startsWith("studio_")) || snapshot?.schema_version === 3
        ? questionnaireForRow(row.questionnaire_snapshot).steps
        : snapshot?.catalogue?.steps ?? null,
      ...(version === INTAKE_UNVERSIONED
        ? { note: "A stored questionnaire carried no version. Its steps are reproduced as stored." }
        : {}),
    });
  }
  const questionnaires = [...byVersion.values()];
  if (needsLegacy) {
    questionnaires.push({
      questionnaire_version: INTAKE_LEGACY_VERSION,
      pinned: false,
      schema_version: null,
      content_digest: null,
      steps: INTAKE_STEPS,
      note: LEGACY_NOTE,
    });
  }
  return {
    description:
      "Every intake questionnaire referenced by client_intake_forms.csv, once each. Match a row's questionnaire_version to an entry here to read its answers (the responses column) against the exact questions, labels and options the client was asked.",
    questionnaires,
  };
}
