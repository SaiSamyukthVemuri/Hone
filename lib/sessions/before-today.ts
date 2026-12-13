import type { LastSessionSummary } from "@/lib/sessions/clinical-summary";
import type { TreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";

export type BeforeTodayInput = {
  lastTreatment: {
    startedAt: string;
    modality: string;
    areaNames: ReadonlyArray<string>;
    aftercareExplainedAt: string | null;
    blockLots: ReadonlyArray<string | null>;
    blockMinutes: ReadonlyArray<number | null>;
    blockReactionNotes: ReadonlyArray<string | null>;
  } | null;
  watchPlan: Pick<LastSessionSummary, "watchLines" | "nextSessionNote"> | null;
  watchPlanStartedAt?: string | null;
  intelligence: Pick<
    TreatmentIntelligence,
    "latestReactionLabel" | "latestToleranceRating" | "areas"
  >;
  client: {
    dateOfBirth: string | null;
    phone: string | null;
    address: string | null;
  };
  clinicalUnavailable?: boolean;
  clientRecordUnavailable?: boolean;
};

export type BeforeToday = {
  unavailable: boolean;
  hasHistory: boolean;
  lastTreated: {
    startedAt: string;
    modality: string;
    areasLine: string | null;
    minutes: number | null;
    probeLot: string | null;
  } | null;
  remember: {
    watchLines: string[];
    plan: string | null;
    hasNotes: boolean;
    sourceStartedAt: string | null;
  };
  response: {
    toleranceRating: number | null;
    reactionLabel: string | null;
    reactionNotes: string | null;
    hasAny: boolean;
  };
  setup: {
    frequency: string | null;
    probe: string | null;
    modeLabel: string | null;
    energyLevel: number | null;
    areaName: string | null;
  } | null;
  latestSetupLine: string | null;
  reminders: string[];
};

function joinAreas(names: ReadonlyArray<string>): string | null {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0];
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

const EMPTY_REMEMBER = { watchLines: [], plan: null, hasNotes: false, sourceStartedAt: null };
const EMPTY_RESPONSE = {
  toleranceRating: null,
  reactionLabel: null,
  reactionNotes: null,
  hasAny: false,
};

function clientRecordReminders(
  client: BeforeTodayInput["client"],
  unavailable: boolean,
): string[] {
  if (unavailable) return [];
  const reminders: string[] = [];
  if (!client.dateOfBirth) reminders.push("Client date of birth not recorded");
  if (!client.phone?.trim()) reminders.push("Client phone not recorded");
  if (!client.address?.trim()) reminders.push("Client address not recorded");
  return reminders;
}

export function buildBeforeToday(input: BeforeTodayInput): BeforeToday {
  const { lastTreatment, watchPlan, intelligence, client } = input;
  const clientRecordUnavailable = input.clientRecordUnavailable === true;

  if (input.clinicalUnavailable) {
    return {
      unavailable: true,
      hasHistory: false,
      lastTreated: null,
      remember: { ...EMPTY_REMEMBER },
      response: { ...EMPTY_RESPONSE },
      setup: null,
      latestSetupLine: null,
      reminders: clientRecordReminders(client, clientRecordUnavailable),
    };
  }

  if (!lastTreatment) {
    return {
      unavailable: false,
      hasHistory: false,
      lastTreated: null,
      remember: { ...EMPTY_REMEMBER, watchLines: [] },
      response: { ...EMPTY_RESPONSE },
      setup: null,
      latestSetupLine: null,
      reminders: [],
    };
  }

  const watchLines = (watchPlan?.watchLines ?? []).filter(
    (l) => l.trim().length > 0,
  );
  const plan = watchPlan?.nextSessionNote?.trim() || null;

  const latestArea = intelligence.areas[0] ?? null;
  const setup =
    latestArea &&
    (latestArea.latestFrequency ||
      latestArea.latestProbe ||
      latestArea.latestModeLabel ||
      latestArea.latestEnergyLevel != null)
      ? {
          frequency: latestArea.latestFrequency,
          probe: latestArea.latestProbe,
          modeLabel: latestArea.latestModeLabel,
          energyLevel: latestArea.latestEnergyLevel,
          areaName: latestArea.name?.trim() || null,
        }
      : null;
  const latestSetupLine = setup
    ? [
        setup.frequency,
        setup.probe,
        setup.modeLabel,
        setup.energyLevel != null ? `EL ${setup.energyLevel}` : null,
      ]
        .filter(Boolean)
        .join(" · ") || null
    : null;

  const minutesTotal = lastTreatment.blockMinutes.reduce<number>(
    (sum, m) =>
      typeof m === "number" && Number.isFinite(m) && m > 0 ? sum + m : sum,
    0,
  );
  const distinctLots = [
    ...new Set(
      lastTreatment.blockLots
        .map((l) => l?.trim())
        .filter((l): l is string => !!l),
    ),
  ];
  const probeLot = distinctLots.length > 0 ? distinctLots.join(", ") : null;

  const reactionNotes =
    lastTreatment.blockReactionNotes
      .map((n) => n?.trim())
      .find((n): n is string => !!n) ?? null;
  const response = {
    toleranceRating: intelligence.latestToleranceRating,
    reactionLabel: intelligence.latestReactionLabel,
    reactionNotes,
    hasAny:
      intelligence.latestToleranceRating != null ||
      intelligence.latestReactionLabel != null ||
      reactionNotes != null,
  };

  const reminders: string[] = [];
  const lotsMissing = lastTreatment.blockLots.filter(
    (l) => !l?.trim(),
  ).length;
  if (lastTreatment.blockLots.length > 0 && lotsMissing > 0) {
    reminders.push(
      "Probe lot number needed before the procedure record is complete",
    );
  }
  if (lastTreatment.blockLots.length === 0) {
    reminders.push("Treatment area not recorded on the last session");
  }
  if (!lastTreatment.aftercareExplainedAt) {
    reminders.push("Aftercare/risks not marked on the last session");
  }
  reminders.push(...clientRecordReminders(client, clientRecordUnavailable));

  return {
    unavailable: false,
    hasHistory: true,
    lastTreated: {
      startedAt: lastTreatment.startedAt,
      modality: lastTreatment.modality,
      areasLine: joinAreas(lastTreatment.areaNames),
      minutes: minutesTotal > 0 ? minutesTotal : null,
      probeLot,
    },
    remember: {
      watchLines,
      plan,
      hasNotes: watchLines.length > 0 || !!plan,
      sourceStartedAt: watchLines.length > 0 || plan ? input.watchPlanStartedAt ?? null : null,
    },
    response,
    setup,
    latestSetupLine,
    reminders,
  };
}
