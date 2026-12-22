import { isDefinitiveDatabaseAnswer, isMissingCommand } from "./save-attempt";
import { dbErrorCode, dbFailureCode } from "@/lib/logging/error-class";
import { shownUnitName } from "./display-name";
import type { ReadingValue } from "./profile-contract";
import type { StudioDevice } from "./selection";
import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export type MachineDbError = {
  message: string;
  code?: string | null;
} | null;

export type MachineDb = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: MachineDbError; status?: number }>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: unknown,
      ) => {
        is: (
          column: string,
          value: null,
        ) => {
          order: (
            column: string,
            opts: { ascending: boolean },
          ) => Promise<{ data: unknown; error: MachineDbError }>;
        };
        order: (
          column: string,
          opts: { ascending: boolean },
        ) => {
          limit: (
            n: number,
          ) => Promise<{ data: unknown; error: MachineDbError }>;
        };
        gt: (
          column: string,
          value: string,
        ) => {
          order: (
            column: string,
            opts: { ascending: boolean },
          ) => {
            limit: (
              n: number,
            ) => Promise<{ data: unknown; error: MachineDbError }>;
          };
        };
        eq: (
          column: string,
          value: unknown,
        ) => {
          limit: (
            n: number,
          ) => Promise<{ data: unknown; error: MachineDbError }>;
          eq: (
            column: string,
            value: unknown,
          ) => {
            limit: (
              n: number,
            ) => Promise<{ data: unknown; error: MachineDbError }>;
          };
        };
        in: (
          column: string,
          values: readonly string[],
        ) => {
          limit: (
            n: number,
          ) => Promise<{ data: unknown; error: MachineDbError }>;
        };
      };
    };
  };
};

export type MachineOutcome<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      dbCode?: string;
      unresolved?: boolean;
      refused?: "access" | "unavailable";
    };

function logReadingsReadFailure(
  code: string,
  extra: { status?: number | null; errorClass?: ReadErrorClass; attempt?: number; event?: string } = {},
): void {
  try {
    console.error(
      JSON.stringify({
        event: extra.event ?? "machine_readings_read_failed",
        code,
        ...(extra.status !== undefined ? { status: extra.status } : {}),
        ...(extra.errorClass ? { errorClass: extra.errorClass } : {}),
        ...(extra.attempt ? { attempt: extra.attempt } : {}),
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
  }
}

type ReadErrorClass = "fetch_failed" | "json_parse" | "other";

function readErrorClass(error: unknown): ReadErrorClass {
  const message = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : undefined;
  if (typeof message !== "string") return "other";
  if (message === "TypeError: fetch failed") return "fetch_failed";
  if (/JSON|Unexpected (token|end)/i.test(message)) return "json_parse";
  return "other";
}

const readStatus = (status: unknown): number | null =>
  typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;

const READ_RETRY_DELAY_MS = 300;

function fail(error: MachineDbError, fallback: string): string {
  return error?.message?.trim() || fallback;
}

type MachineRow = {
  id: string;
  studio_id: string;
  machine_profile_id: string;
  machine_profile_version: number;
  display_name: string;
  installed_options: string[] | null;
  retired_at: string | null;
  is_unspecified?: boolean;
};

export type MachineIdentity = {
  deviceId: string;
  displayName: string;
  retiredAt: string | null;
};

export async function machinesByIds(
  db: MachineDb,
  studioId: string,
  ids: readonly string[],
): Promise<MachineOutcome<MachineIdentity[]>> {
  if (ids.length === 0) return { ok: true, value: [] };
  const { data, error } = await db
    .from("studio_machines")
    .select("id, machine_profile_id, display_name, retired_at")
    .eq("studio_id", studioId)
    .in("id", [...new Set(ids)])
    .limit(200);
  if (error) {
    return { ok: false, error: fail(error, "Could not read machine names.") };
  }
  const rows = (data ?? []) as Array<{
    id: string;
    machine_profile_id: string;
    display_name: string;
    retired_at: string | null;
  }>;
  return {
    ok: true,
    value: rows.map((r) => ({
      deviceId: r.id,
      displayName: shownUnitName(r.display_name, r.machine_profile_id),
      retiredAt: r.retired_at,
    })),
  };
}

// Constraint: null means the read failed, so a caller names the machine generically instead of guessing a model.
export async function unspecifiedMachineIds(db: MachineDb): Promise<ReadonlySet<string> | null> {
  try {
    const { data, error } = await db
      .from("studio_machines")
      .select("id")
      .eq("is_unspecified", true)
      .eq("machine_profile_id", XCELL_PUR_PROFILE_ID)
      .limit(200);
    return error ? null : new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id));
  } catch {
    return null;
  }
}

export async function listStudioMachines(
  db: MachineDb,
  studioId: string,
): Promise<MachineOutcome<StudioDevice[]>> {
  const { data, error } = await db
    .from("studio_machines")
    .select(
      "id, studio_id, machine_profile_id, machine_profile_version, display_name, installed_options, retired_at, is_unspecified",
    )
    .eq("studio_id", studioId)
    .is("retired_at", null)
    .order("display_name", { ascending: true });

  if (error) return { ok: false, error: fail(error, "Could not read machines.") };

  const rows = ((data ?? []) as MachineRow[]).filter((r) => r.is_unspecified !== true);
  return {
    ok: true,
    value: rows.map((r) => ({
      deviceId: r.id,
      studioId: r.studio_id,
      profileId: r.machine_profile_id,
      profileVersion: r.machine_profile_version,
      displayName: shownUnitName(r.display_name, r.machine_profile_id),
      installedOptions: r.installed_options ?? [],
      retiredAt: r.retired_at,
    })),
  };
}

export async function registerStudioMachine(
  db: MachineDb,
  input: {
    studioId: string;
    profileId: string;
    profileVersion: number;
    displayName: string;
    installedOptions?: string[];
  },
): Promise<MachineOutcome<string>> {
  const { data, error } = await db.rpc("register_studio_machine", {
    p_studio_id: input.studioId,
    p_machine_profile_id: input.profileId,
    p_machine_profile_version: input.profileVersion,
    p_display_name: input.displayName,
    p_installed_options: input.installedOptions ?? [],
  });
  if (error) {
    return { ok: false, error: fail(error, "Could not register the machine."), ...(error.code ? { dbCode: String(error.code) } : {}) };
  }
  return { ok: true, value: String(data) };
}

export async function retireStudioMachine(
  db: MachineDb,
  machineId: string,
): Promise<MachineOutcome<boolean>> {
  const { data, error } = await db.rpc("retire_studio_machine", {
    p_machine_id: machineId,
  });
  if (error) {
    return { ok: false, error: fail(error, "Could not retire the machine.") };
  }
  return { ok: true, value: data === true };
}

export async function rememberMachine(
  db: MachineDb,
  input: { studioId: string; machineId: string | null; modeKey: string | null },
): Promise<MachineOutcome<boolean>> {
  const { data, error } = await db.rpc("set_own_default_machine", {
    p_studio_id: input.studioId,
    p_machine_id: input.machineId,
    p_mode_key: input.modeKey,
  });
  if (error) {
    return { ok: false, error: fail(error, "Could not remember that machine.") };
  }
  return { ok: true, value: data != null };
}

type RememberedRow = {
  default_machine_id: string | null;
  default_machine_mode: string | null;
};

export async function readRememberedMachine(
  db: MachineDb,
  practitionerId: string,
): Promise<MachineOutcome<{ machineId: string | null; modeKey: string | null }>> {
  const { data, error } = await db
    .from("practitioners")
    .select("default_machine_id, default_machine_mode")
    .eq("id", practitionerId)
    .order("id", { ascending: true })
    .limit(1);

  if (error) {
    return { ok: false, error: fail(error, "Could not read your machine.") };
  }
  const row = ((data ?? []) as RememberedRow[])[0];
  return {
    ok: true,
    value: {
      machineId: row?.default_machine_id ?? null,
      modeKey: row?.default_machine_mode ?? null,
    },
  };
}

export type ReadingSubmission = {
  stageKey: string | null;
  fieldKey: string;
  value: ReadingValue;
  observationSource: ReadingInputRow["observationSource"];
};

export const OBSERVATION_SOURCES = [
  "practitioner-entered",
  "machine-displayed",
  "device-computed",
  "estimated",
] as const;

export type ObservationSource = (typeof OBSERVATION_SOURCES)[number];

export type ReadingInputRow = {
  stageKey: string | null;
  fieldKey: string;
  value: ReadingValue;
  nativeUnit: string;
  decimals: number;
  observationSource: ObservationSource;
};

export async function recordSetupGroup(
  db: MachineDb,
  input: {
    blockId: string;
    machineId: string;
    modeKey: string;
    groupKey: string | null;
    newGroupRef: string | null;
    channels: number[];
    readings: ReadingInputRow[];
  sessionId: string;
  clientId: string;
  },
): Promise<MachineOutcome<number>> {
  const payload = input.readings.map((r) => ({
    stage_key: r.stageKey,
    field_key: r.fieldKey,
    ...(r.value.kind === "value"
      ? { value: String(r.value.value) }
      : r.value.kind === "text" ? { value_text: r.value.value } : { absence_reason: r.value.reason }),
    native_unit: r.nativeUnit,
    decimals: r.decimals,
    observation_source: r.observationSource,
  }));

  const { data, error } = await db.rpc("record_treatment_setup_group", {
    p_block_id: input.blockId,
    p_studio_machine_id: input.machineId,
    p_mode_key: input.modeKey,
    p_group_key: input.groupKey,
    p_new_group_ref: input.newGroupRef,
    p_channels: input.channels,
    p_readings: payload,
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
  });
  if (error) {
    return { ok: false, error: fail(error, "Could not save those settings.") };
  }
  return { ok: true, value: Number(data ?? 0) };
}

export type SetupSubmissionGroup = {
  groupKey: string | null;
  newGroupRef: string | null;
  channels: number[];
  readings: ReadingInputRow[];
};

export type SetupSubmissionResult = {
  submissionId: string;
  groups: number;
  readings: number;
  reused: boolean;
  blockUpdatedAt: string | null;
};

export async function recordSetupSubmission(
  db: MachineDb,
  input: {
    blockId: string;
    machineId: string;
    modeKey: string;
    idempotencyKey: string;
    groups: SetupSubmissionGroup[];
  sessionId: string;
  clientId: string;
  expectedUpdatedAt?: string | null;
  },
): Promise<MachineOutcome<SetupSubmissionResult>> {
  const submissionArgs = {
    p_block_id: input.blockId,
    p_studio_machine_id: input.machineId,
    p_mode_key: input.modeKey,
    p_idempotency_key: input.idempotencyKey,
    p_groups: input.groups.map((g) => ({
      ...(g.groupKey === null
        ? { new_group_ref: g.newGroupRef }
        : { group_key: g.groupKey }),
      channels: g.channels,
      readings: g.readings.map((r) => ({
        stage_key: r.stageKey,
        field_key: r.fieldKey,
        ...(r.value.kind === "value"
          ? { value: String(r.value.value) }
          : r.value.kind === "text" ? { value_text: r.value.value } : { absence_reason: r.value.reason }),
        native_unit: r.nativeUnit,
        decimals: r.decimals,
        observation_source: r.observationSource,
      })),
    })),
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
  };
  let { data, error } = await db.rpc("record_setup_submission_with_identity", {
    ...submissionArgs,
    p_expected_updated_at: input.expectedUpdatedAt ?? null,
  });
  if (isMissingCommand(error)) {
    ({ data, error } = await db.rpc("record_treatment_setup_submission", submissionArgs));
  }
  if (error) {
    return {
      ok: false,
      error: fail(error, "Could not save those settings."),
      unresolved: !isDefinitiveDatabaseAnswer(error),
    };
  }
  const row = data as Partial<Record<string, unknown>> | null;
  const submissionId = typeof row?.submission_id === "string" ? row.submission_id : null;
  if (!submissionId) {
    return {
      ok: false,
      error:
        "The save did not report which capture it created, so whether it was " +
        "recorded cannot be confirmed.",
      unresolved: true,
    };
  }
  return {
    ok: true,
    value: {
      submissionId,
      groups: Number(row?.groups ?? 0),
      readings: Number(row?.readings ?? 0),
      reused: row?.reused === true,
      blockUpdatedAt: typeof row?.block_updated_at === "string" ? row.block_updated_at : null,
    },
  };
}

export async function setupSubmissionExists(
  db: MachineDb,
  blockId: string,
  sessionId: string,
  idempotencyKey: string,
): Promise<boolean | null> {
  const { data, error } = await db
    .from("treatment_setup_submissions")
    .select("id, session_blocks!inner(session_id)")
    .eq("session_block_id", blockId)
    .eq("session_blocks.session_id", sessionId)
    .eq("idempotency_key", idempotencyKey)
    .limit(1);
  if (error || !Array.isArray(data)) return null;
  return data.length > 0;
}

export type RecordedReading = {
  blockId: string;
  captureId: string | null;
  revision: number;
  deviceId: string;
  profileId: string;
  profileVersion: number;
  modeKey: string;
  groupKey: string;
  channels: number[];
  stageKey: string | null;
  fieldKey: string;
  value: ReadingValue;
  nativeUnit: string;
  decimals: number;
  observationSource: ObservationSource | null;
  recordedAt: string;
};

type ReadingRow = {
  session_block_id: string;
  machine_profile_id: string;
  machine_profile_version: number;
  mode_key: string;
  group_key: string;
  channels: number[] | null;
  stage_key: string | null;
  field_key: string;
  value_text?: string | null;
  value_numeric: string | number | null;
  absence_reason: string | null;
  native_unit: string;
  decimals: number;
  revision: number;
  capture_id: string | null;
  studio_machine_id: string;
  observation_source: string | null;
  recorded_at: string;
};

function toReading(r: ReadingRow): RecordedReading {
  return {
    blockId: r.session_block_id,
    captureId: r.capture_id ?? null,
    revision: r.revision,
    deviceId: r.studio_machine_id,
    profileId: r.machine_profile_id,
    profileVersion: r.machine_profile_version,
    modeKey: r.mode_key,
    groupKey: r.group_key,
    channels: r.channels ?? [],
    stageKey: r.stage_key,
    fieldKey: r.field_key,
    value:
      r.value_text != null ? { kind: "text", value: r.value_text } : r.value_numeric != null
        ? { kind: "value", value: Number(r.value_numeric) }
        : {
            kind: "absent",
            reason:
              (r.absence_reason as "not-recorded" | "not-applicable" | "not-legible") ??
              "not-recorded",
          },
    nativeUnit: r.native_unit,
    decimals: r.decimals,
    observationSource: OBSERVATION_SOURCES.includes(
      r.observation_source as ObservationSource,
    )
      ? (r.observation_source as ObservationSource)
      : null,
    recordedAt: r.recorded_at,
  };
}

export async function publishedModesFor(
  db: MachineDb,
  profileId: string,
  profileVersion: number,
): Promise<MachineOutcome<string[]>> {
  const { data, error } = await db
    .from("machine_profile_mode_contract")
    .select("mode_key, machine_profile_version")
    .eq("machine_profile_id", profileId)
    .order("mode_key", { ascending: true })
    .limit(200);
  if (error) {
    return {
      ok: false,
      error: fail(error, "Could not read the published machine contract."),
    };
  }
  const rows = (data ?? []) as Array<{
    mode_key: string;
    machine_profile_version: number;
  }>;
  return {
    ok: true,
    value: rows
      .filter((r) => r.machine_profile_version === profileVersion)
      .map((r) => r.mode_key),
  };
}

export async function publishMachineContract(
  db: MachineDb,
  input: {
    profileId: string;
    profileVersion: number;
    modeKey: string;
    channelsMax: number | null;
    requiresInstalledOption: string | null;
    fields: ReadonlyArray<{
      stageKey?: string | null;
      fieldKey: string;
      nativeUnit: string;
      decimals: number;
      quantity: string;
      optional?: boolean;
      valueKind?: "number" | "text" | "choice";
      choices?: string[];
    }>;
  },
): Promise<MachineOutcome<number>> {
  const { data, error } = await db.rpc("sync_machine_profile_contract", {
    p_machine_profile_id: input.profileId,
    p_machine_profile_version: input.profileVersion,
    p_mode_key: input.modeKey,
    p_channels_max: input.channelsMax,
    p_requires_installed_option: input.requiresInstalledOption,
    p_fields: input.fields.map((f) => ({
      stage_key: f.stageKey ?? "",
      field_key: f.fieldKey,
      native_unit: f.nativeUnit,
      decimals: f.decimals,
      quantity: f.quantity,
      optional: f.optional ?? false,
      ...(f.valueKind && f.valueKind !== "number" ? { value_kind: f.valueKind, choices: f.choices ?? [] } : {}),
    })),
  });
  if (error) {
    return {
      ok: false,
      error: fail(error, "Could not publish the machine's field contract."),
    };
  }
  return { ok: true, value: Number(data ?? 0) };
}

export async function readingsForBlock(
  db: MachineDb,
  blockId: string,
  sessionId: string,
  opts: { retryDelayMs?: number } = {},
): Promise<MachineOutcome<RecordedReading[]>> {
  const callRead = () =>
    db.rpc("setup_readings_for_block", {
      p_block_id: blockId,
      p_session_id: sessionId,
    });
  let { data, error, status } = await callRead();
  if (error && dbErrorCode(error) === "unknown") {
    logReadingsReadFailure(dbFailureCode(error), {
      event: "machine_readings_read_retried",
      status: readStatus(status),
      errorClass: readErrorClass(error),
      attempt: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, opts.retryDelayMs ?? READ_RETRY_DELAY_MS));
    ({ data, error, status } = await callRead());
  }
  if (error) {
    logReadingsReadFailure(dbFailureCode(error), {
      status: readStatus(status),
      errorClass: dbErrorCode(error) === "unknown" ? readErrorClass(error) : undefined,
    });
    if (error.code === "P0002") {
      return { ok: false, error: "Could not read settings.", refused: "unavailable" };
    }
    if (error.code === "42501") {
      return { ok: false, error: "Could not read settings.", refused: "access" };
    }
    return { ok: false, error: fail(error, "Could not read settings.") };
  }
  if (!Array.isArray(data)) {
    logReadingsReadFailure("shape");
    return { ok: false, error: fail(null, "Could not read settings.") };
  }
  return { ok: true, value: (data as ReadingRow[]).map(toReading) };
}

export async function latestRecordedSetup(
  db: MachineDb,
  studioId: string,
  clientId: string,
  excludeSessionId: string,
): Promise<MachineOutcome<RecordedReading[]>> {
  const { data, error } = await db.rpc("latest_setup_for_client", {
    p_studio_id: studioId,
    p_client_id: clientId,
    p_exclude_session_id: excludeSessionId,
  });

  if (error) {
    return { ok: false, error: fail(error, "Could not read the last setup.") };
  }
  const rows = ((data ?? []) as ReadingRow[]).map(toReading);
  return { ok: true, value: rows };
}

export async function recordBlockMachineIdentity(
  db: MachineDb,
  input: {
    blockId: string;
    sessionId: string;
    clientId: string;
    deviceId: string | null;
    modeKey: string | null;
    profileId: string | null;
    idempotencyKey: string;
    expectedUpdatedAt?: string | null;
  },
): Promise<
  | {
      ok: true;
      updatedAt: string | null;
      reused: boolean;
      identity: { profileId: string | null; deviceId: string | null; modeKey: string | null } | null;
    }
  | { ok: false; error: { code: string }; stale: boolean; unresolved: boolean }
> {
  const { data, error } = await db.rpc("record_block_machine_identity", {
    p_block_id: input.blockId,
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_profile_id: input.deviceId === null ? input.profileId : null,
    p_studio_machine_id: input.deviceId,
    p_mode_key: input.deviceId === null ? null : input.modeKey,
    p_idempotency_key: input.idempotencyKey,
    p_expected_updated_at: input.expectedUpdatedAt ?? null,
  });
  if (error) {
    return {
      ok: false,
      error: { code: dbErrorCode(error) },
      stale: /stale_block_version/.test(error.message ?? ""),
      unresolved: !isDefinitiveDatabaseAnswer(error),
    };
  }
  const row = data as Partial<Record<string, unknown>> | null;
  if (row === null || typeof row !== "object" || typeof row.updated_at !== "string") {
    return { ok: false, error: { code: "unknown" }, stale: false, unresolved: true };
  }
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    ok: true,
    updatedAt: row.updated_at,
    reused: row.reused === true,
    identity: {
      profileId: text(row.machine_profile_id),
      deviceId: text(row.studio_machine_id),
      modeKey: text(row.machine_mode_key),
    },
  };
}
