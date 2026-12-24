"use server";

import { machineModelLabel, XCELL_ONE_CHOICE_LABEL } from "@/lib/machines/display-name";
import { revalidatePath } from "next/cache";
import { readClientLastMachine } from "@/lib/sessions/client-last-machine";
import { validateClientLastMachine } from "@/lib/machines/client-last-machine";
import { createClient } from "@/lib/supabase/server";
import { isAreaOperationId } from "@/lib/machines/area-operation";
import { SETUP_GROUPS_MOVED } from "@/lib/machines/pending-setup";
import { recordedGroupsMoved } from "@/lib/machines/setting-groups";
import {
  getCurrentPractitionerWithStudio,
  studioHasLegacyMachineHistory,
} from "@/lib/supabase/queries";
import {
  activeModes,
  currentProfile,
  type MachineProfile,
} from "@/lib/machines/profile-contract";
import { blockStoredUnitId, blockUsesXcellPur, checkIdentityChoice, storedIdentityMatches } from "@/lib/machines/identity-choice";
import { isCanonicalRetryKey, NON_CANONICAL_KEY_MESSAGE } from "@/lib/machines/retry-key";
import { guardXcellRollout, submissionReceiptLookup } from "@/lib/machines/xcell-rollout-guard";
import { validateSubmittedReadings } from "@/lib/machines/validate-submitted-readings";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import { gatedProfilesFor, offerPublishedModesOnly } from "@/lib/machines/published-offer";
import { modesRequiredToRegister } from "@/lib/machines/listable-profiles";
import {
  isMissingCommand,
  MACHINE_CHOICE_NOT_STORABLE_YET,
} from "@/lib/machines/save-attempt";
import {
  LEGACY_MACHINE_PROFILE_ID,
  legacyMachineOffer,
  type LegacyMachineOffer,
} from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { hasStoredXcellArea, readMostlyOnXcell, readXcellStanding } from "@/lib/machines/xcell-standing";
import { withholdXcellUnits } from "@/lib/machines/xcell-withhold";
import { resolveXcellMultiplexOffer, type XcellModelSwitch, type XcellMultiplexRoute } from "@/lib/machines/xcell-route";
import { readStudioMachineSwitches, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { applyEnabledMachines, enabledUnits, hasRegisteredUnit } from "@/lib/machines/enabled-machines";
import type { Preselect } from "@/lib/machines/preselect";
import { listUnspecifiedMachines, unspecifiedDeviceFor } from "@/lib/machines/unspecified-machine";
import {
  restoreSelectionFromRecordedSetup,
  type RestoredSelection,
} from "@/lib/machines/restore-recorded-selection";
import {
  suggestMachineFromPriorSetup,
  type SuggestedMachine,
} from "@/lib/machines/prior-setup-suggestion";
import { resolveWritingIdentity } from "@/lib/supabase/writing-identity";
import {
  latestRecordedSetup,
  publishedModesFor,
  readingsForBlock,
  recordSetupGroup,
  recordSetupSubmission,
  setupSubmissionExists,
  registerStudioMachine,
  retireStudioMachine,
  type MachineDb,
  type ReadingInputRow,
  type ReadingSubmission,
  type RecordedReading,
  type SetupSubmissionGroup,
} from "@/lib/machines/machine-queries";
import {
  resolveSelection,
  selectDevice,
  selectableDevices,
  type SelectionScope,
  type StudioDevice,
} from "@/lib/machines/selection";
import {
  createDatabaseStore,
  createVerifyingStore,
  DATABASE_PERSISTENCE,
  NO_PERSISTENCE,
  PersistenceUnavailableError,
  ScopeMismatchError,
  type PersistenceCapability,
} from "@/lib/machines/selection-store";
import {
  inventoryUnavailable,
  listStudioDevices,
} from "@/lib/machines/studio-devices";
import { xcellRegistrationState } from "@/lib/machines/xcell-registration-gate";
import { readChartingRollout, ROLLOUT_UNAVAILABLE_MESSAGE, xcellRouteDecision } from "@/lib/rollouts/charting-rollout";
import { listStudioMachines, machinesByIds, recordBlockMachineIdentity } from "@/lib/machines/machine-queries";
import {
  assertSessionForClient,
  SessionLineageError,
} from "@/lib/sessions/session-lineage";

async function machineDb(): Promise<MachineDb> {
  return (await createClient()) as unknown as MachineDb;
}

async function identity(): Promise<SelectionScope | null> {
  const who = await getCurrentPractitionerWithStudio();
  if (!who) return null;
  return { studioId: who.studio.id, practitionerId: who.practitioner.id };
}

function store(db: MachineDb) {
  return createVerifyingStore(
    identity,
    createDatabaseStore(db, (scope) => scope.practitionerId),
  );
}

export type MachineSetupContext = {
  scope: SelectionScope | null;
  devices: StudioDevice[];
  inventoryReason: string | null;
  rolloutNotice: string | null;
  remembered: { deviceId: string; modeKey: string | null } | null;
  rememberedUnavailable: { deviceId: string; reason: string } | null;
  persistence: PersistenceCapability;
  catalogue: MachineProfile[];
  canManageMachines: boolean;
  priorSetup: RecordedReading[];
  recordedSetup: RecordedReading[];
  priorSetupUnavailable: boolean;
  recordedSetupUnavailable: boolean;
  unitNames: Record<string, string>;
  suggestedMachine: SuggestedMachine | null;
  clientLastMachine: { deviceId: string | null; modeKey: string | null; legacy: boolean } | null;
  restoredSelection: RestoredSelection | null;
  legacyMachine: LegacyMachineOffer | null;
  multiplexRoute: XcellMultiplexRoute | null;
  defaultMachine: Preselect;
  manualMachineOnly: boolean;
};

const ANONYMOUS: MachineSetupContext = {
  scope: null,
  devices: [],
  inventoryReason: null,
  rolloutNotice: null,
  remembered: null,
  rememberedUnavailable: null,
  persistence: NO_PERSISTENCE,
  catalogue: [],
  canManageMachines: false,
  priorSetup: [],
  recordedSetup: [],
  priorSetupUnavailable: false,
  recordedSetupUnavailable: false,
  unitNames: {},
  suggestedMachine: null,
  clientLastMachine: null,
  restoredSelection: null,
  legacyMachine: null,
  multiplexRoute: null,
  defaultMachine: null,
  manualMachineOnly: false,
};

async function offeredCatalogue(db: MachineDb, studioId: string, profileIds: readonly string[]): Promise<MachineProfile[]> {
  const catalogue = [...catalogueForRuntime(process.env, studioId)];
  const reads = await Promise.all(
    gatedProfilesFor(catalogue, profileIds).map(async (p) => {
      try {
        const published = await publishedModesFor(db, p.profileId, p.version);
        return [p.profileId, published.ok ? published.value : null] as const;
      } catch {
        return [p.profileId, null] as const;
      }
    }),
  );
  return offerPublishedModesOnly(catalogue, new Map(reads));
}

export async function loadMachineSetupContext(input: {
  clientId: string;
  sessionId: string;
  blockId?: string | null;
}): Promise<MachineSetupContext> {
  const scope = await identity();
  if (!scope) return ANONYMOUS;

  const who = await getCurrentPractitionerWithStudio();

  await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  const catalogue = await offeredCatalogue(db, scope.studioId, inventory.devices.map((d) => d.profileId));

  let remembered: MachineSetupContext["remembered"] = null;
  let rememberedUnavailable: MachineSetupContext["rememberedUnavailable"] = null;
  let persistence = DATABASE_PERSISTENCE;
  let rememberedReadFailed = false;
  try {
    if (inventoryUnavailable(inventory)) {
      const stored = await store(db).read(scope);
      if (stored) {
        rememberedUnavailable = {
          deviceId: stored.deviceId,
          reason:
            "Your machines could not be read just now, so the one remembered for you could not be confirmed. Nothing is selected - try again before charting.",
        };
      }
    } else {
      const resolved = await resolveSelection(
        scope,
        inventory.devices,
        store(db),
        catalogue,
      );
      if (resolved.state === "ready") {
        remembered = {
          deviceId: resolved.device.deviceId,
          modeKey: resolved.mode?.key ?? null,
        };
      } else if (resolved.state === "unavailable") {
        rememberedUnavailable = {
          deviceId: resolved.deviceId,
          reason: resolved.reason,
        };
      } else if (resolved.state === "not-verified") {
        rememberedUnavailable = {
          deviceId: resolved.device.deviceId,
          reason: resolved.reason,
        };
      }
    }
  } catch {
    persistence = NO_PERSISTENCE;
    rememberedReadFailed = true;
  }

  const prior = await latestRecordedSetup(
    db,
    scope.studioId,
    input.clientId,
    input.sessionId,
  );
  const priorSetup = prior.ok ? prior.value : [];
  const priorSetupUnavailable = !prior.ok;

  const suggestedMachine = suggestMachineFromPriorSetup({
    scope,
    remembered: rememberedReadFailed
      ? "not-verified"
      : remembered === null && rememberedUnavailable === null
        ? "none"
        : remembered === null
          ? "unavailable"
          : "selected",
    priorDeviceIds: priorSetup.map((r) => r.deviceId),
    devices: inventory.devices,
    catalogue,
  });

  const recorded = input.blockId
    ? await readingsForBlock(db, input.blockId, input.sessionId)
    : null;
  const recordedSetup = recorded?.ok ? recorded.value : [];
  const recordedSetupUnavailable = recorded !== null && !recorded.ok;

  const restoredSelection = restoreSelectionFromRecordedSetup({
    scope,
    recordedSetup,
    devices: inventory.devices,
    catalogue,
  });

  let legacyMachine: LegacyMachineOffer | null = null;
  try {
    if (await studioHasLegacyMachineHistory(scope.studioId, LEGACY_MACHINE_PROFILE_ID)) {
      legacyMachine = legacyMachineOffer(catalogue);
    }
  } catch {
    legacyMachine = null;
  }

  let multiplexRoute: XcellMultiplexRoute | null = null;
  let switches: StudioMachineSettings | null = null;
  let switchesUnreadable = false;
  try {
    const { studioMachineRpc } = await import("@/lib/machines/studio-machine-rpc");
    const read = await readStudioMachineSwitches(scope.studioId, studioMachineRpc);
    switches = read.kind === "on" ? read.settings : null;
    switchesUnreadable = read.kind === "failed";
  } catch {
    switches = null;
    switchesUnreadable = true;
  }
  const xcellSwitch: XcellModelSwitch = switches ? { available: true, enabled: switches.enabled.includes(XCELL_PUR_PROFILE_ID) } : { available: false };
  if (xcellSwitch.available && xcellSwitch.enabled && !legacyMachine) legacyMachine = legacyMachineOffer(catalogue);
  const xcellOffForNewArea = xcellSwitch.available && !xcellSwitch.enabled && !input.blockId;
  if (xcellOffForNewArea) legacyMachine = null;
  let rolloutUnavailable = false;
  let rolloutOff = false;
  let registeredUnitAllowed = false;
  const hasLiveXcellUnit = inventory.devices.some((d) => d.profileId === XCELL_PUR_PROFILE_ID && d.retiredAt === null);
  if (legacyMachine || hasLiveXcellUnit) {
    const existingUsesXcellPur = input.blockId ? await blockUsesXcellPur(db, input.blockId, input.sessionId) : false;
    const rollout = existingUsesXcellPur ? "on" : await readChartingRollout(scope.studioId);
    const routeDecision = xcellRouteDecision({ existingBlockUsesXcellPur: existingUsesXcellPur, rollout });
    if (routeDecision === "refuse") {
      legacyMachine = null;
      rolloutUnavailable = true;
    } else if (routeDecision === "hide") {
      rolloutOff = true;
    } else if (routeDecision === "offer") {
      registeredUnitAllowed = true;
    }
  }

  const xcellStanding = hasLiveXcellUnit
    ? ("owned" as const)
    : !input.blockId && (legacyMachine || rolloutUnavailable)
      ? readXcellStanding(scope.studioId, hasRegisteredUnit(inventory.devices))
      : ("none" as const);

  const besideXcell = enabledUnits(inventory.devices, switches).filter((d) => d.profileId !== XCELL_PUR_PROFILE_ID);
  const mostlyOnXcell =
    !input.blockId && hasLiveXcellUnit && switches?.defaultModel === XCELL_PUR_PROFILE_ID && hasRegisteredUnit(besideXcell)
      ? readMostlyOnXcell(scope.studioId)
      : false;

  const purProfile = currentProfile(catalogue, XCELL_PUR_PROFILE_ID);
  let unspecifiedUnits: StudioDevice[] = [];
  try {
    const published = purProfile ? await publishedModesFor(db, purProfile.profileId, purProfile.version) : null;
    const placeholders = await listUnspecifiedMachines(db, scope.studioId);
    unspecifiedUnits = placeholders.ok ? placeholders.value : [];
    const savedUnitId = input.blockId ? await blockStoredUnitId(db, input.blockId, input.sessionId) : null;
    let clientLastUnitId: string | null = null;
    if (xcellSwitch.available && xcellSwitch.enabled) {
      try {
        clientLastUnitId = (await readClientLastMachine(input.clientId))?.deviceId ?? null;
      } catch {
        clientLastUnitId = null;
      }
    }
    multiplexRoute = resolveXcellMultiplexOffer({
      switchState: xcellSwitch,
      clientLastUnitId,
      route: {
        savedUnitId,
        legacyOffered: legacyMachine !== null,
        registeredUnitAllowed,
        catalogue,
        devices: inventory.devices,
        unspecifiedUnits,
        studioId: scope.studioId,
        publishedModes: published && published.ok ? published.value : null,
      },
    });
  } catch {
    multiplexRoute = null;
  }
  const routeUnit =
    multiplexRoute?.unspecified && purProfile ? unspecifiedDeviceFor(scope.studioId, purProfile.version, unspecifiedUnits) : null;

  const xcell = await xcellStanding;
  let clientLastMachine: MachineSetupContext["clientLastMachine"] = null;
  try {
    const last = await readClientLastMachine(input.clientId, input.sessionId);
    clientLastMachine = validateClientLastMachine({
      last,
      scope,
      devices: input.blockId ? inventory.devices : enabledUnits(inventory.devices, switches),
      catalogue,
      legacyProfileId: legacyMachine?.profileId ?? null,
      xcell,
      storedXcellArea: last?.unnamed === true && (await hasStoredXcellArea(scope.studioId)),
    });
  } catch {
    clientLastMachine = null;
  }

  const unitNames: Record<string, string> = {};
  const needNames = [
    ...priorSetup.map((r) => r.deviceId),
    ...recordedSetup.map((r) => r.deviceId),
    ...(rememberedUnavailable ? [rememberedUnavailable.deviceId] : []),
  ].filter((id): id is string => typeof id === "string" && id.length > 0);

  if (needNames.length > 0) {
    const named = await machinesByIds(db, scope.studioId, needNames);
    if (named.ok) {
      for (const m of named.value) unitNames[m.deviceId] = m.displayName;
      if (rememberedUnavailable) {
        const stored = named.value.find(
          (m) => m.deviceId === rememberedUnavailable!.deviceId,
        );
        if (stored?.retiredAt) {
          rememberedUnavailable = {
            deviceId: stored.deviceId,
            reason: `${stored.displayName} was taken out of service. Choose a replacement - nothing is selected for you.`,
          };
        }
      }
    }
  }

  const offered = withholdXcellUnits({ rollout: rolloutUnavailable ? "unavailable" : rolloutOff || xcellOffForNewArea ? "off" : "available", devices: inventory.devices, remembered, suggestedMachine, restoredSelection, clientLastMachine });

  const selectableIds = new Set(selectableDevices(scope, offered.devices, catalogue).map((x) => x.device.deviceId));
  const enabledOnly = applyEnabledMachines({
    settings: switches,
    creating: !input.blockId,
    devices: offered.devices,
    legacyOffered: legacyMachine !== null,
    xcell,
    mostlyOnXcell: await mostlyOnXcell,
    unreadable: switchesUnreadable || inventory.source === "unreadable",
    remembered: offered.remembered,
    suggestedMachine: offered.suggestedMachine,
    clientLastMachine: offered.clientLastMachine,
    isSelectable: (d) => selectableIds.has(d.deviceId),
  });
  if (!enabledOnly.legacyOffered) legacyMachine = null;

  return {
    scope,
    devices: routeUnit ? [...enabledOnly.devices, routeUnit] : enabledOnly.devices,
    inventoryReason: rolloutUnavailable ? ROLLOUT_UNAVAILABLE_MESSAGE : inventory.reason,
    rolloutNotice: rolloutUnavailable ? ROLLOUT_UNAVAILABLE_MESSAGE : null,
    remembered: enabledOnly.remembered,
    rememberedUnavailable,
    persistence,
    catalogue,
    canManageMachines: who?.practitioner.role === "owner",
    priorSetup,
    recordedSetup,
    priorSetupUnavailable,
    recordedSetupUnavailable,
    unitNames,
    suggestedMachine: enabledOnly.suggestedMachine,
    restoredSelection: offered.restoredSelection,
    manualMachineOnly: enabledOnly.manualOnly,
    legacyMachine,
    multiplexRoute,
    clientLastMachine: enabledOnly.clientLastMachine,
    defaultMachine: enabledOnly.defaultMachine,
  };
}

const BLOCK_CHANGED_ELSEWHERE =
  "This settings block was changed elsewhere. Reload the session and re-apply your edit.";

export type ActionResult =
  | { ok: true }
  | {
      ok: false;
      code: "unauthenticated" | "rejected" | "unknown" | "not_persisted";
      error: string;
    };

export async function rememberMachineSelectionAction(choice: {
  deviceId: string;
  modeKey: string | null;
}): Promise<ActionResult> {
  const scope = await identity();
  if (!scope) {
    return {
      ok: false,
      code: "unauthenticated",
      error: "Sign in to choose a machine.",
    };
  }

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);

  try {
    const picked = await selectDevice(
      scope,
      choice.deviceId,
      choice.modeKey,
      inventory.devices,
      store(db),
      catalogueForRuntime(process.env, scope.studioId),
    );
    if (!picked.ok) return { ok: false, code: "rejected", error: picked.message };
    return { ok: true };
  } catch (e) {
    if (e instanceof PersistenceUnavailableError) {
      return {
        ok: false,
        code: "not_persisted",
        error: "Your machine choice could not be saved just now. Try again.",
      };
    }
    if (e instanceof ScopeMismatchError) {
      return {
        ok: false,
        code: "rejected",
        error: "That machine choice could not be checked for your account.",
      };
    }
    throw e;
  }
}

export async function clearMachineSelectionAction(): Promise<ActionResult> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }
  const db = await machineDb();
  try {
    await store(db).write(scope, null);
    return { ok: true };
  } catch {
    return { ok: false, code: "not_persisted", error: "Could not clear it." };
  }
}

export async function recordBlockMachineIdentityAction(input: {
  clientId: string;
  sessionId: string;
  blockId: string;
  deviceId: string | null;
  modeKey: string | null;
  profileId: string | null;
  expectedUpdatedAt?: string | null;
  idempotencyKey: string;
}): Promise<
  ActionResult & {
    updatedAt?: string;
    reused?: boolean;
    identity?: { profileId: string | null; deviceId: string | null; modeKey: string | null };
  }
> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in to choose a machine." };
  }
  if (!isCanonicalRetryKey(input.idempotencyKey)) {
    return { ok: false, code: "rejected", error: NON_CANONICAL_KEY_MESSAGE };
  }
  const db = await machineDb();
  const choice = { deviceId: input.deviceId, modeKey: input.modeKey, profileId: input.profileId };
  const allowed = await checkIdentityChoice(db, scope, choice);
  let deferredRefusal: string | null = null;
  if (!allowed.ok) {
    const alreadyStored = await storedIdentityMatches(db, { blockId: input.blockId, sessionId: input.sessionId }, choice);
    if (alreadyStored || allowed.reason === "availability") deferredRefusal = allowed.error;
    else if (allowed.reason === "unreadable") return { ok: false, code: "unknown", error: allowed.error };
    else return { ok: false, code: "rejected", error: allowed.error };
  }
  if (allowed.ok) {
    const rolloutOk = await guardXcellRollout(db, {
      studioId: scope.studioId,
      unitProfileId: allowed.unitProfileId,
      deviceId: input.deviceId,
      blockId: input.blockId,
      sessionId: input.sessionId,
      receiptUnreadable: true,
    });
    if (!rolloutOk.ok) return { ok: false, code: "rejected", error: rolloutOk.error };
  }
  try {
    await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
    const out = await recordBlockMachineIdentity(db, {
      blockId: input.blockId,
      sessionId: input.sessionId,
      clientId: input.clientId,
      deviceId: input.deviceId,
      modeKey: input.modeKey,
      profileId: input.profileId,
      expectedUpdatedAt: input.expectedUpdatedAt ?? null,
      idempotencyKey: input.idempotencyKey,
    });
    if (!out.ok) {
      if (out.stale) {
        return { ok: false, code: "rejected", error: BLOCK_CHANGED_ELSEWHERE };
      }
      if (isMissingCommand(out.error)) {
        return { ok: false, code: "rejected", error: MACHINE_CHOICE_NOT_STORABLE_YET };
      }
      if (deferredRefusal !== null && !out.unresolved) {
        return { ok: false, code: "rejected", error: deferredRefusal };
      }
      return out.unresolved
        ? { ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." }
        : { ok: false, code: "rejected", error: "That machine choice could not be saved for this area." };
    }
    revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
    return {
      ok: true,
      reused: out.reused,
      ...(out.updatedAt ? { updatedAt: out.updatedAt } : {}),
      ...(out.identity ? { identity: out.identity } : {}),
    };
  } catch {
    return { ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." };
  }
}

const XCELL_ALREADY_REGISTERED = "This studio already has its Apilus xCell Pur registered.";

export async function registerMachineAction(input: {
  profileId: string;
  displayName: string;
  installedOptions?: string[];
}): Promise<ActionResult & { machineId?: string }> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }

  const profile = currentProfile(catalogueForRuntime(process.env, scope.studioId), input.profileId);
  if (!profile || profile.availability !== "active") {
    return {
      ok: false,
      code: "rejected",
      error:
        "That machine model is not offered yet. A model becomes available only after its evidence review.",
    };
  }

  if (profile.profileId === XCELL_PUR_PROFILE_ID) {
    const rollout = await xcellRegistrationState(scope.studioId);
    if (rollout === "error") return { ok: false, code: "unknown", error: ROLLOUT_UNAVAILABLE_MESSAGE };
    if (rollout !== "on") return { ok: false, code: "rejected", error: "That machine model is not offered yet. A model becomes available only after its evidence review." };
  }

  const name = input.displayName.trim();
  if (name.length === 0 || name.length > 80) {
    return {
      ok: false,
      code: "rejected",
      error: "Give the machine a name between 1 and 80 characters.",
    };
  }

  const db = await machineDb();

  const published = await publishedModesFor(
    db,
    profile.profileId,
    profile.version,
  );
  if (!published.ok) {
    return { ok: false, code: "rejected", error: published.error };
  }
  const wanted = modesRequiredToRegister(profile, published.value);
  const missing = wanted.length === 0 ? activeModes(profile).map((m) => m.key) : wanted.filter((m) => !published.value.includes(m));
  if (missing.length > 0) {
    return {
      ok: false,
      code: "rejected",
      error:
        `No published field contract covers ${machineModelLabel(profile)} ` +
        `version ${profile.version} (${missing.join(", ")}). A machine cannot be ` +
        `registered until its contract is published, because its settings could ` +
        `not then be recorded.`,
    };
  }

  if (profile.profileId === XCELL_PUR_PROFILE_ID) {
    const existing = await listStudioMachines(db, scope.studioId);
    if (!existing.ok) return { ok: false, code: "rejected", error: existing.error };
    if (existing.value.some((m) => m.profileId === XCELL_PUR_PROFILE_ID)) {
      return { ok: false, code: "rejected", error: XCELL_ALREADY_REGISTERED };
    }
  }

  const isXcell = profile.profileId === XCELL_PUR_PROFILE_ID;
  const made = await registerStudioMachine(db, {
    studioId: scope.studioId,
    profileId: profile.profileId,
    profileVersion: profile.version,
    displayName: isXcell ? XCELL_ONE_CHOICE_LABEL : name,
    installedOptions: input.installedOptions ?? [],
  });
  if (!made.ok) {
    if (isXcell && made.dbCode === "23505" && made.error.includes("studio_machines_studio_display_name_uniq")) return { ok: false, code: "rejected", error: XCELL_ALREADY_REGISTERED };
    return { ok: false, code: "rejected", error: made.error };
  }

  return { ok: true, machineId: made.value };
}

export async function retireMachineAction(
  machineId: string,
): Promise<ActionResult> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }
  const db = await machineDb();
  const done = await retireStudioMachine(db, machineId);
  if (!done.ok) return { ok: false, code: "rejected", error: done.error };
  return { ok: true };
}

export async function recordReadingsAction(input: {
  blockId: string;
  machineId: string;
  modeKey: string;
  groupKey: string | null;
  newGroupRef: string | null;
  channels: number[];
  readings: ReadingSubmission[];
  clientId: string;
  sessionId: string;
}): Promise<ActionResult & { written?: number }> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }
  await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  if (input.readings.length === 0) {
    return { ok: false, code: "rejected", error: "Nothing to save." };
  }

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  const placeholders = await listUnspecifiedMachines(db, scope.studioId);
  const device = [...inventory.devices, ...(placeholders.ok ? placeholders.value : [])].find((d) => d.deviceId === input.machineId);
  if (!device) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine is not registered to this studio.",
    };
  }
  const rolloutOk = await guardXcellRollout(db, {
    studioId: scope.studioId,
    unitProfileId: device.isUnspecified === true ? null : device.profileId,
    deviceId: input.machineId,
    blockId: input.blockId,
    sessionId: input.sessionId,
  });
  if (!rolloutOk.ok) return { ok: false, code: "rejected", error: rolloutOk.error };

  const profile = currentProfile(await offeredCatalogue(db, scope.studioId, [device.profileId]), device.profileId);
  const mode = profile
    ? activeModes(profile).find((m) => m.key === input.modeKey)
    : undefined;
  if (!profile || !mode) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine does not offer that mode.",
    };
  }

  const checkedRows = validateSubmittedReadings(
    device,
    profile,
    input.modeKey,
    input.readings,
    input.channels,
  );
  if ("error" in checkedRows) {
    return { ok: false, code: "rejected", error: checkedRows.error };
  }
  const rows = checkedRows.rows;

  const written = await recordSetupGroup(db, {
    blockId: input.blockId,
    machineId: input.machineId,
    modeKey: input.modeKey,
    groupKey: input.groupKey,
    newGroupRef: input.newGroupRef,
    sessionId: input.sessionId,
    clientId: input.clientId,
    channels: input.channels,
    readings: rows,
  });
  if (!written.ok) {
    return { ok: false, code: "rejected", error: written.error };
  }
  return { ok: true, written: written.value };
}

export async function recordSetupSubmissionAction(input: {
  blockId: string;
  machineId: string;
  modeKey: string;
  expectedGroupKeys?: string[];
  idempotencyKey: string;
  groups: Array<{
    groupKey: string | null;
    newGroupRef: string | null;
    channels: number[];
    readings: ReadingSubmission[];
  }>;
  clientId: string;
  sessionId: string;
  expectedUpdatedAt?: string | null;
}): Promise<
  ActionResult & {
    submissionId?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
    updatedAt?: string;
  }
> {
  if (!isCanonicalRetryKey(input.idempotencyKey)) {
    return { ok: false, code: "rejected", error: NON_CANONICAL_KEY_MESSAGE };
  }
  const who = await resolveWritingIdentity();
  if (!who.ok) {
    return { ok: false, code: who.code, error: who.error };
  }
  const scope = {
    studioId: who.value.studio.id,
    practitionerId: who.value.practitioner.id,
  };
  if (input.groups.length === 0) {
    return { ok: false, code: "rejected", error: "Nothing to save." };
  }
  if (input.groups.some((g) => g.readings.length === 0)) {
    return { ok: false, code: "rejected", error: "Nothing to save." };
  }
  try {
    await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  } catch (e) {
    if (e instanceof SessionLineageError) {
      return {
        ok: false,
        code: "rejected",
        error:
          "This treatment could not be confirmed as this client's. Reload the chart before saving again. Nothing was recorded.",
      };
    }
    throw e;
  }

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  const placeholders = await listUnspecifiedMachines(db, scope.studioId);
  const device = [...inventory.devices, ...(placeholders.ok ? placeholders.value : [])].find((d) => d.deviceId === input.machineId);
  if (!device) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine is not registered to this studio.",
    };
  }
  const rolloutOk = await guardXcellRollout(db, {
    studioId: scope.studioId,
    unitProfileId: device.isUnspecified === true ? null : device.profileId,
    deviceId: input.machineId,
    blockId: input.blockId,
    sessionId: input.sessionId,
    receipt: submissionReceiptLookup(() => setupSubmissionExists(db, input.blockId, input.sessionId, input.idempotencyKey)),
  });
  if (!rolloutOk.ok) return { ok: false, code: "rejected", error: rolloutOk.error };

  const profile = currentProfile(await offeredCatalogue(db, scope.studioId, [device.profileId]), device.profileId);
  const mode = profile
    ? activeModes(profile).find((m) => m.key === input.modeKey)
    : undefined;
  if (!profile || !mode) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine does not offer that mode.",
    };
  }

  const groups: SetupSubmissionGroup[] = [];
  for (const g of input.groups) {
    const checked = validateSubmittedReadings(
      device,
      profile,
      input.modeKey,
      g.readings,
      g.channels,
    );
    if ("error" in checked) {
      return { ok: false, code: "rejected", error: checked.error };
    }
    groups.push({
      groupKey: g.groupKey,
      newGroupRef: g.newGroupRef,
      channels: g.channels,
      readings: checked.rows,
    });
  }

  if (input.expectedGroupKeys && groups.some((g) => g.groupKey !== null)) {
    const committed = await setupSubmissionExists(
      db,
      input.blockId,
      input.sessionId,
      input.idempotencyKey,
    );
    if (committed !== true) {
      const current = await readingsForBlock(db, input.blockId, input.sessionId);
      if (!current.ok) {
        return { ok: false, code: "rejected", error: SETUP_GROUPS_MOVED };
      }
      const seen = current.value.map((r) => r.groupKey);
      if (recordedGroupsMoved(input.expectedGroupKeys, seen)) {
        return { ok: false, code: "rejected", error: SETUP_GROUPS_MOVED };
      }
    }
  }

  const out = await recordSetupSubmission(db, {
    blockId: input.blockId,
    machineId: input.machineId,
    modeKey: input.modeKey,
    idempotencyKey: input.idempotencyKey,
    sessionId: input.sessionId,
    clientId: input.clientId,
    groups,
    expectedUpdatedAt: input.expectedUpdatedAt ?? null,
  });
  if (!out.ok && /stale_block_version/.test(out.error)) {
    return { ok: false, code: "rejected", error: BLOCK_CHANGED_ELSEWHERE };
  }
  if (!out.ok) {
    return {
      ok: false,
      code: out.unresolved ? "unknown" : "rejected",
      error: out.error,
    };
  }
  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  return {
    ok: true,
    submissionId: out.value.submissionId,
    captures: out.value.groups,
    written: out.value.readings,
    reused: out.value.reused,
    ...(out.value.blockUpdatedAt ? { updatedAt: out.value.blockUpdatedAt } : {}),
  };
}

export async function readingsForBlockAction(input: {
  blockId: string;
  clientId: string;
  sessionId: string;
}): Promise<ReadingsRead> {
  const scope = await identity();
  if (!scope) return { ok: false, refused: "access" };
  try {
    await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  } catch (e) {
    if (e instanceof SessionLineageError) return { ok: false, refused: "unavailable" };
    throw e;
  }
  const db = await machineDb();
  const got = await readingsForBlock(db, input.blockId, input.sessionId);
  if (!got.ok) return got.refused ? { ok: false, refused: got.refused } : { ok: false };

  const unitNames: Record<string, string> = {};
  const ids = got.value
    .map((r) => r.deviceId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length > 0) {
    const named = await machinesByIds(db, scope.studioId, ids);
    if (named.ok) for (const m of named.value) unitNames[m.deviceId] = m.displayName;
  }
  return { ok: true, readings: got.value, unitNames };
}

export type ReadingsRead =
  | {
      ok: true;
      readings: RecordedReading[];
      unitNames: Record<string, string>;
    }
  | { ok: false; refused?: "access" | "unavailable" };

export async function listSelectableForCaller(): Promise<
  Array<{ deviceId: string; displayName: string; profile: MachineProfile; modes: string[] }>
> {
  const scope = await identity();
  if (!scope) return [];
  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  return selectableDevices(scope, inventory.devices, await offeredCatalogue(db, scope.studioId, inventory.devices.map((d) => d.profileId))).map(
    ({ device, profile }) => ({
      deviceId: device.deviceId,
      displayName: device.displayName,
      profile,
      modes: activeModes(profile).map((m) => m.key),
    }),
  );
}

export type AreaCreateClaimLookup =
  | { ok: true; found: true; blockId: string }
  | { ok: true; found: false }
  | { ok: false; error: string };

export async function lookupAreaCreateClaimAction(input: {
  clientId: string;
  sessionId: string;
  idempotencyKey: string;
}): Promise<AreaCreateClaimLookup> {
  const { clientId, sessionId, idempotencyKey } = input;
  const scope = await identity();
  if (!scope) {
    return { ok: false, error: "Sign in to check whether that save completed." };
  }

  if (!isAreaOperationId(idempotencyKey)) {
    return { ok: false, error: "That save could not be identified." };
  }

  try {
    await assertSessionForClient(scope.studioId, clientId, sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) {
      return {
        ok: false,
        error: "This treatment could not be confirmed as this client's.",
      };
    }
    throw cause;
  }

  const db = await createClient();
  const { data, error } = await db
    .from("treatment_area_create_claims")
    .select("block_id")
    .eq("session_id", sessionId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (error) {
    return { ok: false, error: "That save could not be checked just now." };
  }
  if (!data) return { ok: true, found: false };
  return { ok: true, found: true, blockId: data.block_id as string };
}
