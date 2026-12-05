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
import { withholdXcellUnits } from "@/lib/machines/xcell-withhold";
import { resolveXcellMultiplexOffer, type XcellModelSwitch, type XcellMultiplexRoute } from "@/lib/machines/xcell-route";
import { readStudioMachineSettings, type StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import { applyEnabledMachines } from "@/lib/machines/enabled-machines";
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

// MPX-03 — the machine workflow's server surface.
//
// IDENTITY IS DERIVED, NEVER SUBMITTED - BUT THE SUBJECT OF THE CHART IS NOT
// IDENTITY, AND CONFLATING THE TWO CAUSED A REAL DEFECT.
//
// No action here accepts a studio id or a practitioner id: those are ACTOR
// facts, they come from `getCurrentPractitionerWithStudio`, and there is
// nothing for a client to forge.
//
// `loadMachineSetupContext` originally took no arguments at all, on the theory
// that accepting nothing is safest. It is not: with no client in scope the
// next-visit panel could only ask "what was recorded in this STUDIO", which in
// a multi-client studio is the wrong record and showed one client's settings on
// another's chart (Codex, 9c6fbbe5).
//
// Which client's chart is open is a ROUTE fact, not a claim of authority. The
// correct handling is the one every other charting action in this directory
// already uses since PR #286: take it, then AUTHORIZE it with
// `assertSessionForClient` against the server-derived studio. Accepting a
// parameter and trusting a parameter are different things. Identity comes from `getCurrentPractitionerWithStudio`, which
// validates the auth token against GoTrue on every request and re-checks the
// selected-studio cookie.
//
// AUTHORITY IS THE DATABASE'S. Every write calls a 0223 command that resolves
// the caller itself (`own_practitioner_in_studio` / `is_studio_owner`) and
// returns NULL or raises for anyone else. Direct table DML is revoked from
// every runtime role, so these commands are the only way in. The scope check in
// `createVerifyingStore` is a second, earlier refusal - deliberate repetition.
//
// THE SYNTHETIC PROFILE CANNOT REACH PRODUCTION. `catalogueForRuntime` is
// `server-only`, requires `HONE_SYNTHETIC_MACHINE_PROFILE === "1"`, and refuses
// production outright. The catalogue the client receives is whatever the SERVER
// decided, so the browser cannot enable anything.

/** The narrow slice of the Supabase client this workflow needs. */
async function machineDb(): Promise<MachineDb> {
  // ONE cast, at the seam. `MachineDb` names the two capabilities used - `rpc`
  // and a filtered `select` - rather than accepting a whole client, so a reader
  // can see the authority this module takes. The runtime object is the real
  // authenticated client; only the type is narrowed.
  return (await createClient()) as unknown as MachineDb;
}

async function identity(): Promise<SelectionScope | null> {
  const who = await getCurrentPractitionerWithStudio();
  if (!who) return null;
  return { studioId: who.studio.id, practitionerId: who.practitioner.id };
}

/** The real store, wrapped in the scope check. */
function store(db: MachineDb) {
  return createVerifyingStore(
    identity,
    createDatabaseStore(db, (scope) => scope.practitionerId),
  );
}

export type MachineSetupContext = {
  scope: SelectionScope | null;
  devices: StudioDevice[];
  /** Set when there is nothing to offer and the reason is worth showing. */
  inventoryReason: string | null;
  /** Set when the platform rollout could not be read for this studio: shown beside the machine choices whether or not the studio has another machine. */
  rolloutNotice: string | null;
  /** The stored selection, ONLY when it is actually usable for charting. */
  remembered: { deviceId: string; modeKey: string | null } | null;
  /**
   * Set when the store holds a machine that cannot be used, with the reason.
   *
   * Forwarding the stored id raw made the panel show nothing chosen - because
   * `selectableDevices` excludes a retired, deregistered, unknown-profile or
   * stale-version unit - while still reporting a machine as remembered, and
   * with none of the explanation `resolveSelection` had already produced
   * (Codex, 1a39a51f).
   */
  rememberedUnavailable: { deviceId: string; reason: string } | null;
  persistence: PersistenceCapability;
  /**
   * The catalogue the SERVER resolved. Carries the synthetic demo profile only
   * when the gate allowed it, which is why the client never holds the gate.
   */
  catalogue: MachineProfile[];
  /** Whether the caller may register or retire a machine. */
  canManageMachines: boolean;
  /** The most recent recorded setup in this studio, for next-visit prep. */
  priorSetup: RecordedReading[];
  /**
   * What is ALREADY RECORDED against the block being charted.
   *
   * THE DEFECT THIS CLOSES: a recorded capture was permanent and INVISIBLE.
   * `setup_capture_history_for_block` and `readingsForBlockAction` were both
   * built, granted and proved against Postgres, and neither reached a screen,
   * so after a page load the practitioner saw nothing and could only
   * re-record - appending a second immutable capture indistinguishable from a
   * genuine mid-treatment change - or guess.
   *
   * EMPTY WITHOUT A BLOCK ID, which is not a special case to apologise for: in
   * create mode the block has no row, so there is nothing recorded against it
   * yet, by definition.
   */
  recordedSetup: RecordedReading[];
  /** The recorded-captures read failed; empty here would be a lie. */
  /**
   * The next-visit guidance read FAILED, as distinct from this client
   * having no previous treatment. See `recordedSetupUnavailable`; same
   * rule, different surface.
   */
  priorSetupUnavailable: boolean;
  recordedSetupUnavailable: boolean;
  /**
   * Recorded unit id -> the studio's own name for it.
   *
   * Resolved here rather than in the component because only the server can see
   * a RETIRED unit: `listStudioMachines` excludes those in SQL so they cannot
   * reach a picker, which also meant nothing could NAME one. A studio with two
   * units of the same model needs the name most once one is out of service
   * (Codex, 27061e88).
   *
   * RENAMED from `priorUnitNames` when the recorded-setup surface landed. It
   * now names the units of BOTH reads plus the unusable stored selection, from
   * one lookup, so a name tied to the prior setup alone was misleading - and a
   * misleading field name on a clinical surface is worth a mechanical rename.
   */
  unitNames: Record<string, string>;
  /**
   * The unit this client's last recorded setup used, OFFERED when nothing is
   * remembered for the practitioner. Never a selection: the panel shows it and
   * she accepts it. Null whenever the rule in prior-setup-suggestion offers
   * nothing.
   */
  suggestedMachine: SuggestedMachine | null;
  /**
   * THIS CLIENT's most recent machine (their last treatment area's saved identity),
   * validated against the inventory: a unit the picker would refuse, or a model that
   * is not the existing workflow, is dropped. It outranks the practitioner's
   * remembered preference for a NEW area: the previous machine
   * means this client's last machine, not the practitioner's last pick anywhere.
   */
  clientLastMachine: { deviceId: string | null; modeKey: string | null; legacy: boolean } | null;
  /**
   * The unit and mode the block's LAST SAVED capture used, so a reopened visit
   * comes back as it was saved. Selection only: it is never written to the
   * remembered default. Null when there is no block or the rule in
   * restore-recorded-selection restores nothing.
   */
  restoredSelection: RestoredSelection | null;
  /**
   * The existing charting workflow as a choice in the one selector, offered
   * ONLY where this studio has that workflow's history (a treatment area with
   * a legacy mode, or one already saved as that model). Null for a studio
   * that has never charted that way; nothing tenant-specific lives in code.
   */
  legacyMachine: LegacyMachineOffer | null;
  /** MultiPlex as a mode of the one xCell choice: the xCell Pur unit to route it through, or null (nothing changes). */
  multiplexRoute: XcellMultiplexRoute | null;
  /** The studio's default machine for a NEW area while the owner's switches apply (0419). The lowest-priority preselect. */
  defaultMachine: Preselect;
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
};

/** Everything the panel needs, derived entirely on the server. */
// THE PUBLICATION GATE (HON-81; lib/machines/published-offer.ts). The catalogue the picker receives, and the one a save is checked against,
// offer a 3G first-slice mode only once its contract row is published. Production publication runs only from a commit already on
// production, so this code is live before those contracts. Reads only the gated profiles among `profileIds`; a failed read fails CLOSED for
// those profiles and touches no other (xCell Pur, the synthetic profile). Saved charts render against the full catalogue, unaffected.
async function offeredCatalogue(db: MachineDb, profileIds: readonly string[]): Promise<MachineProfile[]> {
  const catalogue = [...catalogueForRuntime()];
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
  /** Route values. Authorized below against the server-derived studio. */
  clientId: string;
  sessionId: string;
  /**
   * The settings block being charted, when one exists.
   *
   * FOLDED INTO THIS LOAD RATHER THAN A SECOND ACTION CALL, deliberately. The
   * panel loads on demand precisely because an extra server-action POST to
   * this route broke two browser specs - repeat-client-fast-charting
   * classifies any POST without an idempotencyKey as a source re-read, and
   * conditional-numbing-notes lost its save to a racing round trip. Reading
   * the block's captures in a SECOND call would reintroduce exactly that.
   */
  blockId?: string | null;
}): Promise<MachineSetupContext> {
  const scope = await identity();
  if (!scope) return ANONYMOUS;

  const who = await getCurrentPractitionerWithStudio();

  // The session must belong to BOTH this studio AND this route client, or the
  // prior-setup read below would be reading another client's chart. Throws.
  await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  const catalogue = await offeredCatalogue(db, inventory.devices.map((d) => d.profileId));

  // RESOLVED AGAINST THE CURRENT INVENTORY AND CATALOGUE, not forwarded raw.
  //
  // `resolveSelection` already distinguishes ready / unavailable /
  // not-verified and carries the reason for each; this loader used to skip it
  // and hand the panel the stored id whatever its state. The panel then
  // rendered no chosen machine - `selectableDevices` correctly excludes a
  // retired, deregistered, unknown-profile or stale-version unit - while the
  // status line still reported one as remembered, with no explanation
  // (Codex, 1a39a51f).
  let remembered: MachineSetupContext["remembered"] = null;
  let rememberedUnavailable: MachineSetupContext["rememberedUnavailable"] = null;
  let persistence = DATABASE_PERSISTENCE;
  // A FAILED READ IS "COULD NOT TELL", NOT "NOTHING REMEMBERED" (Codex, #1240
  // 4408610747). Both leave `remembered` and `rememberedUnavailable` null, so
  // without this the next-visit suggestion below read a failure as "none" and
  // offered the previous visit's unit beside a choice that may exist.
  let rememberedReadFailed = false;
  try {
    if (inventoryUnavailable(inventory)) {
      // AN UNREADABLE INVENTORY IS NOT A DEREGISTRATION.
      //
      // `listStudioDevices` returns an EMPTY array with source "unreadable"
      // when the read itself fails. Resolving a stored selection against that
      // empty array concludes "no longer registered to this studio", which
      // asserts a fact from missing data: the unit's existence is unknown, not
      // disproved. studio-devices' own header already draws this distinction -
      // "emptiness here means nothing about the studio" - and this loader was
      // ignoring it (Codex, d3e8b17b).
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
      // "none" leaves both null: nothing is stored, which is not a problem to
      // report.
    }
  } catch {
    // A failed read must not claim the choice is kept. The panel then says so.
    persistence = NO_PERSISTENCE;
    rememberedReadFailed = true;
  }

  // THE SESSION ON SCREEN IS EXCLUDED, and `input.sessionId` is safe to pass
  // because `assertSessionForClient` above has already authorized it against
  // this studio and client - this is the same value, not a second claim.
  // Without it the guidance could be today's own capture (Codex, #860
  // 4289974654).
  const prior = await latestRecordedSetup(
    db,
    scope.studioId,
    input.clientId,
    input.sessionId,
  );
  const priorSetup = prior.ok ? prior.value : [];
  // AND WHETHER THAT READ FAILED, which an empty list cannot say.
  //
  // BEYOND THE REPORTED FINDING, and named as such. Codex found the
  // conflation on the recorded-history read (#860 4300759932); the
  // enumeration of every failure-to-empty conversion found this one, on
  // next-visit GUIDANCE. The harm is different and still real: a failed
  // read tells her this client has no previous treatment, so she charts
  // without reference to settings that exist and that she would otherwise
  // have worked from.
  //
  // Same shape as `recordedSetupUnavailable`, deliberately: one way of
  // saying "the surface could not answer" rather than two.
  const priorSetupUnavailable = !prior.ok;

  // OFFERED ONLY WHEN NOTHING IS REMEMBERED OR UNUSABLE, so it can never sit
  // beside a stored choice or its "taken out of service" explanation. A failed
  // prior read yields an empty list and so offers nothing; a failed
  // remembered-machine read is "not-verified" and offers nothing either.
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

  // ONE LOOKUP, for the two things that need to see a RETIRED unit.
  //
  // Both were unreachable before, for the same reason: every existing query
  // excluded retired units, so nothing could name one.
  //   1. next-visit guidance, which fell back to the model once the recorded
  //      unit was retired;
  //   2. the unavailable WORDING - `resolveSelection`'s "was taken out of
  //      service" branch cannot fire from here, because a retired unit is not
  //      in the device list it searches, so it said "no longer registered to
  //      this studio" instead. That asserts the unit does not exist when it
  //      does, which is the same error one layer up from the unreadable-
  //      inventory case above.
  //
  // Degrades silently: if this read fails, names are simply absent and the
  // wording stays as resolved. A failed cosmetic lookup must not cost the
  // practitioner the setup itself.
  // WHAT IS ALREADY RECORDED against the block being charted, read in the
  // SAME round trip. Empty without a block, which in create mode is simply
  // true: the block has no row, so nothing is recorded against it.
  //
  // A FAILED READ IS REPORTED, NOT FLATTENED TO EMPTY. This surface is
  // reassurance - "here is what you have already recorded" - and a failed
  // cosmetic read must not cost her the chart, so it still degrades rather
  // than throwing. What changed is that it no longer degrades to a LIE:
  // `[]` renders as "nothing recorded", which is the one message that invites
  // her to record again and append a second immutable capture
  // (Codex, #860 4290452722).
  //
  // NULL WHEN THERE IS NO BLOCK, which is a third state and genuinely empty:
  // in create mode the block has no row, so nothing is recorded against it and
  // nothing failed.
  // BOUND TO THE ROUTE'S SESSION. This call site was NOT named in the
  // finding - the enumeration of every action taking a block id found it -
  // and it is the one the panel uses on every open, so an unbound read here
  // renders another client's captures under "Recorded this treatment"
  // without anyone crafting a save at all.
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

  // OFFERED FROM THE STUDIO'S OWN HISTORY (read in lib/supabase/queries, as
  // this module reads no clinical table itself). A failed read offers nothing.
  let legacyMachine: LegacyMachineOffer | null = null;
  try {
    if (await studioHasLegacyMachineHistory(scope.studioId, LEGACY_MACHINE_PROFILE_ID)) {
      legacyMachine = legacyMachineOffer(catalogue);
    }
  } catch {
    legacyMachine = null;
  }

  // MULTIPLEX AS A MODE OF THE ONE xCELL CHOICE (HON-71). A route only where the existing choice is offered, the contract row is
  // PUBLISHED and the studio has a usable unit; a failed read means no route, and the studio's form is exactly what it was.
  let multiplexRoute: XcellMultiplexRoute | null = null;
  // THE OWNER'S SWITCHES (0419), read once. Null (the machine_switches rollout is off for this studio, or the read failed) changes nothing
  // below. When XCell Pur is on, the xCell choice is offered by the switch even for a studio with no xCell history.
  let switches: StudioMachineSettings | null = null;
  try {
    const { studioMachineRpc } = await import("@/lib/machines/studio-machine-rpc");
    switches = await readStudioMachineSettings(scope.studioId, studioMachineRpc);
  } catch {
    switches = null;
  }
  const xcellSwitch: XcellModelSwitch = switches ? { available: true, enabled: switches.enabled.includes(XCELL_PUR_PROFILE_ID) } : { available: false };
  if (xcellSwitch.available && xcellSwitch.enabled && !legacyMachine) legacyMachine = legacyMachineOffer(catalogue);
  // THE SWITCH OFF APPLIES TO A NEW AREA: history alone must not keep offering the existing xCell choice (and with it MultiPlex) once the owner
  // switched the xCell off. An EXISTING area keeps the machine it was charted with, so this is for a new area only.
  // The same OFF applies to the xCell Pur UNIT: without the legacy wrapper the picker would list a live unit as an ordinary native machine, and a new
  // MultiPlex area could be saved from it. It is withheld from a NEW area with its remembered and suggested selections (an existing area keeps its own).
  const xcellOffForNewArea = xcellSwitch.available && !xcellSwitch.enabled && !input.blockId;
  if (xcellOffForNewArea) legacyMachine = null;
  // PLATFORM ROLLOUT. Only a studio that is OFFERED the legacy xCell choice has anything to gate, so the rollout and
  // the existing-block read happen ONLY then: a studio with no xCell history makes no rollout read and keeps its own reason, so a rollout
  // outage (or a deploy ahead of the migration) cannot degrade machine setup for every studio. An EXISTING MultiPlex block keeps its route
  // whatever the rollout says. For a new setup: on = offer, off = no route, and a FAILED read must NOT degrade (that would save a new setup
  // under the legacy machine): the context refuses retryably.
  let rolloutUnavailable = false;
  let rolloutOff = false;
  let registeredUnitAllowed = false;
  // THE ROLLOUT IS READ FOR A STUDIO THAT HAS THE xCELL IN ANY FORM: legacy xCell history OR a live registered xCell Pur unit. A studio with neither
  // makes no read (an outage cannot touch it). Only pilot studios register a unit, so the extra reads stay few. Without this, a studio that registered
  // a unit during the pilot kept starting new MultiPlex setups after the rollout was turned Off.
  const hasLiveXcellUnit = inventory.devices.some((d) => d.profileId === XCELL_PUR_PROFILE_ID && d.retiredAt === null);
  if (legacyMachine || hasLiveXcellUnit) {
    const existingUsesXcellPur = input.blockId ? await blockUsesXcellPur(db, input.blockId, input.sessionId) : false;
    const rollout = existingUsesXcellPur ? "on" : await readChartingRollout(scope.studioId);
    const routeDecision = xcellRouteDecision({ existingBlockUsesXcellPur: existingUsesXcellPur, rollout });
    if (routeDecision === "refuse") {
      // WITHHOLD the legacy xCell offer too: with it on screen a new setup could be saved under the legacy machine, which may be the wrong
      // machine on a clinical record. Nothing is lost: an existing block keeps its route, and a retry reads the rollout again.
      legacyMachine = null;
      rolloutUnavailable = true;
    } else if (routeDecision === "hide") {
      rolloutOff = true;
    } else if (routeDecision === "offer") {
      registeredUnitAllowed = true;
    }
  }

  // THE ROUTE: MultiPlex is offered to EVERY studio once the contract is published; it needs no registered machine, no xCell history
  // and no rollout. The rollout above only decides whether a REGISTERED xCell unit may be the route's unit. A failed read means no route.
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
  // The placeholder travels as a DEVICE of this context only so the panel can resolve it by id; no list built from `devices` shows it.
  const routeUnit =
    multiplexRoute?.unspecified && purProfile ? unspecifiedDeviceFor(scope.studioId, purProfile.version, unspecifiedUnits) : null;

  // THE CLIENT'S OWN LAST MACHINE, validated like any other choice.
  let clientLastMachine: MachineSetupContext["clientLastMachine"] = null;
  try {
    clientLastMachine = validateClientLastMachine({
      last: await readClientLastMachine(input.clientId),
      scope,
      devices: inventory.devices,
      catalogue,
      legacyProfileId: legacyMachine?.profileId ?? null,
    });
  } catch {
    clientLastMachine = null;
  }

  const unitNames: Record<string, string> = {};
  const needNames = [
    ...priorSetup.map((r) => r.deviceId),
    // THE RECORDED BLOCK'S UNITS TOO, in the same lookup. A treatment recorded
    // on a unit that has since been retired is exactly the case that must
    // still name it, and only the server can see one.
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

  // WHEN THE ROLLOUT COULD NOT BE READ, THE xCELL UNIT IS WITHHELD WHOLE, not only its legacy-choice wrapper: with the wrapper gone the picker
  // would list a registered xCell Pur unit as an ordinary machine, and a new setup saved from it would be recorded under the native identity
  // while it is unknown whether this studio may use it. Every selection that could point at such a unit is withheld with it.
  const offered = withholdXcellUnits({ rollout: rolloutUnavailable ? "unavailable" : rolloutOff || xcellOffForNewArea ? "off" : "available", devices: inventory.devices, remembered, suggestedMachine, restoredSelection, clientLastMachine });

  // THE OWNER'S SWITCHES ON A NEW AREA'S PICKER: only enabled models are listed, and the studio default is the lowest-priority preselect. An
  // EXISTING area keeps every machine it was charted with, so a saved treatment on a model now off still reopens with its readings.
  const selectableIds = new Set(selectableDevices(scope, offered.devices, catalogue).map((x) => x.device.deviceId));
  const enabledOnly = applyEnabledMachines({
    settings: switches,
    creating: !input.blockId,
    devices: offered.devices,
    legacyOffered: legacyMachine !== null,
    remembered: offered.remembered,
    suggestedMachine: offered.suggestedMachine,
    clientLastMachine: offered.clientLastMachine,
    isSelectable: (d) => selectableIds.has(d.deviceId),
  });
  // XCell Pur off withdraws the existing xCell entry (above, for a new area); MultiPlex keeps its own placeholder route, as before the switches.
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

/** Remember a machine for the CALLER, in the caller's own studio. */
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
      catalogueForRuntime(),
    );
    if (!picked.ok) return { ok: false, code: "rejected", error: picked.message };
    return { ok: true };
  } catch (e) {
    if (e instanceof PersistenceUnavailableError) {
      // A FIXED SENTENCE: the error's own text can carry database wording.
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

/** Forget the remembered machine. The visible "Change machine" path. */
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

/**
 * SAVE THE MACHINE CHOSEN FOR AN EXISTING TREATMENT AREA (migration 0301).
 *
 * This is the saved TREATMENT RECORD, kept apart from the remembered
 * preference `rememberMachineSelectionAction` writes: one is the truth about
 * this area, the other only a suggestion for the next one. Studio and actor are
 * derived in the database; the route's own client and session bind the block.
 * Either a registered unit (with its mode) or, for the existing xCell
 * workflow, a model with no unit and no mode.
 */
export async function recordBlockMachineIdentityAction(input: {
  clientId: string;
  sessionId: string;
  blockId: string;
  deviceId: string | null;
  modeKey: string | null;
  profileId: string | null;
  /** The block version the host form is holding (its optimistic-concurrency token). */
  expectedUpdatedAt?: string | null;
  /** One key per pick, reused by every retry of it: a write whose answer was lost is answered again from its receipt (0301). */
  idempotencyKey: string;
}): Promise<
  ActionResult & {
    updatedAt?: string;
    /** The key matched an earlier write: the version and identity are the ones THAT write produced. */
    reused?: boolean;
    identity?: { profileId: string | null; deviceId: string | null; modeKey: string | null };
  }
> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in to choose a machine." };
  }
  // A KEY THAT IS NOT ALREADY CANONICAL IS REFUSED BEFORE ANYTHING IS READ OR SENT (see lib/machines/retry-key.ts): the receipt lookup and the write
  // must see the very same string.
  if (!isCanonicalRetryKey(input.idempotencyKey)) {
    return { ok: false, code: "rejected", error: NON_CANONICAL_KEY_MESSAGE };
  }
  const db = await machineDb();
  // BEFORE ANYTHING IS WRITTEN: the same contract `rememberMachineSelectionAction` enforces.
  const choice = { deviceId: input.deviceId, modeKey: input.modeKey, profileId: input.profileId };
  const allowed = await checkIdentityChoice(db, scope, choice);
  // A REFUSAL MUST NOT STOP THE RETRY OF A WRITE THAT ALREADY COMMITTED. The command answers a repeated
  // key from its receipt BEFORE it looks at the unit, but this preflight runs first: a unit retired since, or an inventory read that
  // fails, would otherwise refuse the retry and the caller would drop the key. So the receipt-aware command decides when
  //   * the unit is merely not available now (retired/unknown/foreign): the command itself refuses those for a NEW write; or
  //   * the block already stores exactly this choice (the receipt table is readable by no API role; the block is the proof).
  // An impossible pair for a NEW write is still refused here, and an unreadable inventory is "unknown": the key is kept.
  let deferredRefusal: string | null = null;
  if (!allowed.ok) {
    const alreadyStored = await storedIdentityMatches(db, { blockId: input.blockId, sessionId: input.sessionId }, choice);
    if (alreadyStored || allowed.reason === "availability") deferredRefusal = allowed.error;
    else if (allowed.reason === "unreadable") return { ok: false, code: "unknown", error: allowed.error };
    else return { ok: false, code: "rejected", error: allowed.error };
  }
  // THE ROLLOUT, ASKED AGAIN AT WRITE TIME. Only a choice that passed the contract check is assigned a NEW identity here; a deferred
  // refusal (a unit retired since, or a choice the block already stores) is the receipt-aware command's to answer.
  if (allowed.ok) {
    const rolloutOk = await guardXcellRollout(db, {
      studioId: scope.studioId,
      unitProfileId: allowed.unitProfileId,
      deviceId: input.deviceId,
      blockId: input.blockId,
      sessionId: input.sessionId,
      // The identity command's receipt is readable by no API role, so a retry of a save that committed (and was changed since) cannot be
      // recognised here; the refusal says so instead of claiming nothing was ever saved.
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
      // CHECKED INSIDE THE COMMAND'S TRANSACTION, and the new version comes back from
      // the same UPDATE ... RETURNING: no separate read can race it.
      expectedUpdatedAt: input.expectedUpdatedAt ?? null,
      idempotencyKey: input.idempotencyKey,
    });
    if (!out.ok) {
      if (out.stale) {
        return { ok: false, code: "rejected", error: BLOCK_CHANGED_ELSEWHERE };
      }
      // 0301 not applied yet: say so, never "saved".
      if (isMissingCommand(out.error)) {
        return { ok: false, code: "rejected", error: MACHINE_CHOICE_NOT_STORABLE_YET };
      }
      // The command refused a NEW write the preflight had deferred to it: say why, in the preflight's own words.
      if (deferredRefusal !== null && !out.unresolved) {
        return { ok: false, code: "rejected", error: deferredRefusal };
      }
      // UNKNOWN IS NOT REJECTED. With no database answer the write may have committed; "unknown" keeps the
      // key so the caller can ask again and be answered from the receipt, instead of treating the pick as reverted.
      return out.unresolved
        ? { ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." }
        : { ok: false, code: "rejected", error: "That machine choice could not be saved for this area." };
    }
    // Like Save: a stored pick must reach the session page data, or a reopened editor shows the pre-pick identity.
    revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
    return {
      ok: true,
      reused: out.reused,
      ...(out.updatedAt ? { updatedAt: out.updatedAt } : {}),
      ...(out.identity ? { identity: out.identity } : {}),
    };
  } catch {
    // A THROW AFTER THE WRITE WAS SENT SAYS NOTHING ABOUT IT: unknown, not "not saved".
    return { ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." };
  }
}

/**
 * Register a physical machine. OWNER ONLY, refused in the database.
 *
 * The profile must be one the server's own catalogue offers, so a client cannot
 * register a unit against an unverified or invented profile id.
 */
const XCELL_ALREADY_REGISTERED = "This studio already has its xCell registered.";

export async function registerMachineAction(input: {
  profileId: string;
  displayName: string;
  installedOptions?: string[];
}): Promise<ActionResult & { machineId?: string }> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }

  // THE CURRENT VERSION, not the first one listed (Codex, #860 4308488012).
  //
  // `find` took the FIRST entry with this id, which with two versions present
  // can be v1 while v2 is current - so the device row stored a superseded
  // version and every charting surface then treated the unit's own readings as
  // historical, leaving it effectively unselectable with no way out but
  // deleting and re-registering.
  //
  // THE AVAILABILITY CHECK STAYS HERE, and that is why the resolver does not
  // do it: requiring the CURRENT version to be active is what makes a model
  // withdrawn at v2 unregisterable. A resolver that filtered availability
  // itself would have handed back the still-active v1 instead.
  const profile = currentProfile(catalogueForRuntime(), input.profileId);
  if (!profile || profile.availability !== "active") {
    return {
      ok: false,
      code: "rejected",
      error:
        "That machine model is not offered yet. A model becomes available only after its evidence review.",
    };
  }

  // ROLLOUT GATE (Sam): only allowlisted studios may register the xCell. The same answer as the listing, enforced here so a forged form
  // cannot bypass it; the message does not reveal the rollout.
  if (profile.profileId === XCELL_PUR_PROFILE_ID) {
    const rollout = await xcellRegistrationState(scope.studioId);
    // A failed read is NOT "off": say so, retryably, rather than pretend the model does not exist.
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

  // CONSUME A PUBLISHED CONTRACT; NEVER AUTHOR ONE.
  //
  // An earlier version of this action PUBLISHED the field contract as part of
  // registration. That was wrong in kind, not just in degree: the contract is
  // a GLOBAL product fact, so letting a studio owner write it meant one
  // tenant's owner could change the units and precision every other tenant
  // records against, and rewrite the meaning of a version under which readings
  // had already been captured. Publication is now deployment authority only
  // (`sync_machine_profile_contract`, granted to service_role).
  //
  // What registration does instead is REFUSE a unit the studio could not then
  // chart against. Recording fails closed without a published contract, so
  // without this check an owner could register a machine that silently cannot
  // be used, and discover it only at capture time.
  const published = await publishedModesFor(
    db,
    profile.profileId,
    profile.version,
  );
  if (!published.ok) {
    return { ok: false, code: "rejected", error: published.error };
  }
  // A 3G first-slice mode that is not yet published is withheld, not required (the same rule as the settings list), so a Junior still
  // registers on its published modes while its newer ones wait for their contracts. Nothing published at all is still refused.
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

  // ONE xCell (HON-71): a studio has one xCell Pur unit. A second registration is refused with a clear message, and a failed read refuses
  // too (it cannot be shown that none exists). The owner check itself stays in the database command.
  if (profile.profileId === XCELL_PUR_PROFILE_ID) {
    const existing = await listStudioMachines(db, scope.studioId);
    if (!existing.ok) return { ok: false, code: "rejected", error: existing.error };
    if (existing.value.some((m) => m.profileId === XCELL_PUR_PROFILE_ID)) {
      return { ok: false, code: "rejected", error: XCELL_ALREADY_REGISTERED };
    }
  }

  // THE xCell'S NAME IS FIXED, so the database's unique name index (studio_machines_studio_display_name_uniq, 0223) is the atomic
  // one-xCell-per-studio guarantee: two owner tabs that both pass the inventory read above cannot both insert it. (A retired unit keeps
  // its name reserved, so retiring it is not an undo that frees the name.)
  const isXcell = profile.profileId === XCELL_PUR_PROFILE_ID;
  const made = await registerStudioMachine(db, {
    studioId: scope.studioId,
    profileId: profile.profileId,
    // The VERSION comes from the server's catalogue, never from the client, so
    // a unit cannot be registered against a contract version that does not
    // exist.
    profileVersion: profile.version,
    displayName: isXcell ? XCELL_ONE_CHOICE_LABEL : name,
    installedOptions: input.installedOptions ?? [],
  });
  if (!made.ok) {
    // The racing second insert: ONLY the unique name index's violation (SQLSTATE 23505 on that constraint) is the race; any other error passes through. Same message as the read-time refusal.
    if (isXcell && made.dbCode === "23505" && made.error.includes("studio_machines_studio_display_name_uniq")) return { ok: false, code: "rejected", error: XCELL_ALREADY_REGISTERED };
    return { ok: false, code: "rejected", error: made.error };
  }

  return { ok: true, machineId: made.value };
}

/** Take a unit out of service. Owner only, refused in the database. */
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
  /**
   * EXACTLY ONE OF THE TWO (Codex, #860 4305780322). This door revises the
   * group `groupKey` names, or asks for a new one under the caller's own
   * placeholder - it never chooses an identity.
   */
  groupKey: string | null;
  newGroupRef: string | null;
  channels: number[];
  readings: ReadingSubmission[];
  /**
   * THE AUTHORIZED ROUTE, and the reason these are required.
   *
   * This action had no client or session context, so it could not apply the
   * `assertSessionForClient` lineage check the other charting actions use,
   * and `assert_setup_scope` derived only the block's studio. A practitioner
   * is a member of the WHOLE studio, so a stale page or a tampered request
   * carrying another client's block id appended IMMUTABLE readings to the
   * wrong client's treatment (Codex, #860 4297032712).
   *
   * They are checked twice on purpose: here, against the server-derived
   * studio, and again inside the command. The application check gives a
   * clear refusal; the SQL check is what stops a future caller from
   * omitting it.
   */
  clientId: string;
  sessionId: string;
}): Promise<ActionResult & { written?: number }> {
  const scope = await identity();
  if (!scope) {
    return { ok: false, code: "unauthenticated", error: "Sign in first." };
  }
  // THE ROUTE IS AUTHORIZED BEFORE ANYTHING IS WRITTEN. `assertSessionForClient`
  // resolves the session against the SERVER-DERIVED studio and this client,
  // so a block id from another client's chart cannot be smuggled in by a
  // stale page or a crafted call.
  await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  if (input.readings.length === 0) {
    return { ok: false, code: "rejected", error: "Nothing to save." };
  }

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  // a saved MultiPlex area may hold the studio's "Machine not specified" placeholder, which no inventory list carries.
  const placeholders = await listUnspecifiedMachines(db, scope.studioId);
  const device = [...inventory.devices, ...(placeholders.ok ? placeholders.value : [])].find((d) => d.deviceId === input.machineId);
  if (!device) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine is not registered to this studio.",
    };
  }
  // THE ROLLOUT, ASKED AGAIN AT WRITE TIME: a form opened while the xCell unit was offered can still submit after it was switched Off.
  // A block that already stores this unit is unaffected. Asked before the readings are validated: a refusal here sends nothing.
  const rolloutOk = await guardXcellRollout(db, {
    studioId: scope.studioId,
    // the placeholder never meets the platform rollout (that belongs to the registered xCell unit).
    unitProfileId: device.isUnspecified === true ? null : device.profileId,
    deviceId: input.machineId,
    blockId: input.blockId,
    sessionId: input.sessionId,
  });
  if (!rolloutOk.ok) return { ok: false, code: "rejected", error: rolloutOk.error };

  // THE CURRENT VERSION (Codex, #860 4308488012): `activeModes` below reads
  // the modes OFF this profile, so a first-match v1 offers a superseded
  // mode list for a unit whose contract has moved on.
  // THE PUBLICATION GATE holds here too, not only in the picker: a 3G first-slice mode whose contract is unpublished (or unreadable) is refused.
  const profile = currentProfile(await offeredCatalogue(db, [device.profileId]), device.profileId);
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

  // VALIDATE EVERY READING THROUGH THE PROFILE-AWARE VALIDATOR, then take the
  // field's unit and precision from what it resolved.
  //
  // An earlier version of this block derived the descriptor from
  // nativeFieldGroups and checked only that the field EXISTS. That was a
  // partial reimplementation of lib/machines/validate-reading.ts, which was
  // already written for exactly this and checks more than I had:
  //
  //   * malformed_value - a negative current or duration. The database has no
  //     equivalent constraint, so without this an impossible value becomes an
  //     IMMUTABLE clinical row through the ordinary UI;
  //   * stale_profile_version - the device is registered against a contract
  //     version, and `version` below is the DEVICE's, not the catalogue's. A
  //     direct action call bypasses selectableDevices, so without this the
  //     action could derive version-N units while the RPC stamps the row with
  //     the device's older version: a permanently mislabelled reading;
  //   * unknown_field / unknown_mode / channel bounds /
  //     mode_requires_installed_option, against the options the device
  //     actually has.
  //
  // Both gaps found by Codex at a66f5ec9. The lesson is the same one twice:
  // reach for the validator that exists rather than re-deriving a weaker
  // version of it at the call site.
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

/**
 * Record ONE SAVE - every settings group the practitioner entered - atomically.
 *
 * WHY THIS EXISTS BESIDE `recordReadingsAction`. Several separate calls, one
 * per group, cannot have three properties that a save needs (Codex, #860
 * 6157725545): a failure on the third group cannot roll back the first two;
 * two groups claiming the same probe are two individually valid calls the
 * database cannot see as related; and a lost response is indistinguishable
 * from a deliberate second capture, so retrying was unsafe. One command, one
 * transaction, one retry key.
 *
 * `recordReadingsAction` is KEPT, and is not a special case of this. A group
 * recorded through it was recorded on its own, which is a true fact about it
 * and is why the capture's submission id is null there.
 *
 * EVERY GROUP IS VALIDATED BEFORE ANY IS SENT. A group that fails validation
 * must not be discovered after the request is in flight: the command would
 * refuse the whole save, which is correct, but the practitioner would have
 * waited for a round trip to be told something this process already knew.
 */
export async function recordSetupSubmissionAction(input: {
  blockId: string;
  machineId: string;
  modeKey: string;
  /**
   * The recorded group keys the caller's draft was built from (Codex, #860
   * 4305780322).
   *
   * OPTIONAL, AND THAT IS DELIBERATE: the per-group action and older callers
   * do not send it, and a caller that cannot say what it saw must not be
   * silently blocked from saving. Absent means "no claim", and the check below
   * is skipped. What it buys when present is the staleness refusal.
   */
  expectedGroupKeys?: string[];
  idempotencyKey: string;
  groups: Array<{
    /**
     * EXACTLY ONE OF THE TWO (Codex, #860 4305780322). `groupKey` revises the
     * group it names; `newGroupRef` is the form's own local placeholder for a
     * group the DATABASE will name. The action does not reinterpret which is
     * which - it validates readings and passes identity through.
     */
    groupKey: string | null;
    newGroupRef: string | null;
    channels: number[];
    readings: ReadingSubmission[];
  }>;
  /**
   * THE AUTHORIZED ROUTE, and the reason these are required.
   *
   * This action had no client or session context, so it could not apply the
   * `assertSessionForClient` lineage check the other charting actions use,
   * and `assert_setup_scope` derived only the block's studio. A practitioner
   * is a member of the WHOLE studio, so a stale page or a tampered request
   * carrying another client's block id appended IMMUTABLE readings to the
   * wrong client's treatment (Codex, #860 4297032712).
   *
   * They are checked twice on purpose: here, against the server-derived
   * studio, and again inside the command. The application check gives a
   * clear refusal; the SQL check is what stops a future caller from
   * omitting it.
   */
  clientId: string;
  sessionId: string;
  /** The block version the host form holds; see recordBlockMachineIdentityAction. */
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
  // AN IDENTITY REFUSAL IS DEFINITIVE, NOT UNKNOWN (Codex, #860 4308620487).
  // `identity()` calls `getCurrentPractitionerWithStudio()`, which THROWS on a
  // removed membership or an invalid studio selection — before any RPC, so
  // nothing is written. The entry's `catch` turns any throw into
  // `{ kind: "unknown" }`, which keeps the retry key and freezes the draft and
  // the mode buttons: correct for a lost answer, and a deadlock here, because
  // every retry meets the same refusal.
  //
  // THE SAME HELPER AS THE INITIAL WRITE, so the two cannot drift apart the
  // way the previous pair of pre-write-refusal fixes did.
  // A KEY THAT IS NOT ALREADY CANONICAL IS REFUSED FIRST, before any read or write (lib/machines/retry-key.ts): the receipt lookup and the command
  // must see the very same string, and nothing is trimmed or rewritten.
  if (!isCanonicalRetryKey(input.idempotencyKey)) {
    return { ok: false, code: "rejected", error: NON_CANONICAL_KEY_MESSAGE };
  }
  const who = await resolveWritingIdentity();
  if (!who.ok) {
    // THE HELPER'S OWN CODE, so `unauthenticated` still reaches the caller as
    // `unauthenticated`. Collapsing both to `rejected` here would have been
    // the quiet way to make a failing test pass.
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
  // THE ROUTE IS AUTHORIZED BEFORE ANYTHING IS WRITTEN. `assertSessionForClient`
  // resolves the session against the SERVER-DERIVED studio and this client,
  // so a block id from another client's chart cannot be smuggled in by a
  // stale page or a crafted call.
  //
  // AND A REFUSAL HERE IS A REFUSAL, NOT AN UNKNOWN OUTCOME (Codex, #860
  // 4304930968). This throws, and the entry's `catch` maps a throw to the
  // unresolved state — which keeps the retry key and freezes the draft, the
  // machine and mode pickers, and the host's Cancel button. Nothing has been
  // written at this point, so there is nothing ambiguous to protect: she was
  // left with a form she could neither save nor dismiss, in which every
  // retry repeats the same lineage refusal and the state can never settle.
  //
  // That deadlock is a consequence of rounds 14 and 20 freezing each control
  // correctly for a genuinely unresolved save, with nothing distinguishing
  // that from a refusal that merely arrived the same way.
  //
  // CAUGHT BY TYPE, not with a blanket try/catch. Reporting a genuinely
  // ambiguous write as `rejected` is the opposite error, and it unfreezes
  // the draft and releases the key — the duplicate-capture defect rounds 16
  // and 17 closed.
  try {
    await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  } catch (e) {
    if (e instanceof SessionLineageError) {
      return {
        ok: false,
        code: "rejected",
        error:
          "This treatment could not be confirmed as this client's. Reload the chart before saving again — nothing was recorded.",
      };
    }
    // ANYTHING ELSE KEEPS ITS THROW. An unrecognised failure here has not
    // been shown to be a non-write, and guessing in the unfreezing direction
    // is the direction that costs a duplicate clinical record.
    throw e;
  }

  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  // a saved MultiPlex area may hold the studio's "Machine not specified" placeholder, which no inventory list carries.
  const placeholders = await listUnspecifiedMachines(db, scope.studioId);
  const device = [...inventory.devices, ...(placeholders.ok ? placeholders.value : [])].find((d) => d.deviceId === input.machineId);
  if (!device) {
    return {
      ok: false,
      code: "rejected",
      error: "That machine is not registered to this studio.",
    };
  }
  // THE ROLLOUT, ASKED AGAIN AT WRITE TIME: a form opened while the xCell unit was offered can still submit after it was switched Off.
  // A block that already stores this unit is unaffected. Asked before the readings are validated: a refusal here sends nothing.
  const rolloutOk = await guardXcellRollout(db, {
    studioId: scope.studioId,
    // the placeholder never meets the platform rollout (that belongs to the registered xCell unit).
    unitProfileId: device.isUnspecified === true ? null : device.profileId,
    deviceId: input.machineId,
    blockId: input.blockId,
    sessionId: input.sessionId,
    // A save carrying a key whose submission already committed is a lost-answer RETRY: the command replays it (or refuses a different payload).
    receipt: submissionReceiptLookup(() => setupSubmissionExists(db, input.blockId, input.sessionId, input.idempotencyKey)),
  });
  if (!rolloutOk.ok) return { ok: false, code: "rejected", error: rolloutOk.error };

  // THE CURRENT VERSION (Codex, #860 4308488012): `activeModes` below reads
  // the modes OFF this profile, so a first-match v1 offers a superseded
  // mode list for a unit whose contract has moved on.
  // THE PUBLICATION GATE holds here too, not only in the picker: a 3G first-slice mode whose contract is unpublished (or unreadable) is refused.
  const profile = currentProfile(await offeredCatalogue(db, [device.profileId]), device.profileId);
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

  // CROSS-GROUP CHANNEL EXCLUSIVITY IS NOT RE-IMPLEMENTED HERE. The command
  // enforces it, which is the point of having moved it there - a check in this
  // process is bypassed by anything calling the RPC directly, and a check in
  // both is two definitions of one rule. The form warns before the round trip
  // through `settingGroupIssues`; this relies on the database.
  // THE RECORDED GROUPS MUST NOT HAVE MOVED (Codex, #860 4305780322).
  //
  // Group identities are derived from the snapshot the caller's draft was
  // built from, so two page loads that both add a group both pick the SAME
  // next key - and `record_setup_group_in_scope` takes the second as the next
  // REVISION of the first. Two distinct probe sets merge into one timeline and
  // only the second's values read as current: a silent loss of what she
  // recorded first. `setting-groups.ts` already names that outcome for a
  // sibling case and calls it "one guard away from a corrupt clinical
  // record"; this is the guard, for the case that is actually reachable.
  //
  // COMPARED HERE RATHER THAN IN THE FORM, so the read and the write are one
  // request: the window is this function's own microseconds instead of a
  // user-visible round trip. It is still DETECTION - durable allocation of the
  // identity is the real fix and needs the command, which is 0223's to make.
  //
  // BLOCK-WIDE, not scope-wide, because revisions are allocated per (block,
  // group_key): a collision does not care which device or mode produced it.
  //
  // NARROWED TO THE REVISE PATH, now that identities are server-issued.
  //
  // A save made entirely of NEW groups cannot collide any more: the database
  // issues each key under a block-wide lock, so a draft built from a stale
  // snapshot still lands as its own distinct group. Refusing it would cost a
  // practitioner a reload in a case where nothing can go wrong, and a guard
  // that cries wolf gets ignored.
  //
  // A REVISE is still worth refusing. She decided to record a change relative
  // to the setup she was looking at; if that set has moved, her baseline has
  // moved with it. Nothing is lost either way - captures are append-only - but
  // being told to look again is the honest answer to a stale picture.
  //
  // A COMMITTED RETRY IS RESOLVED BEFORE THIS CHECK, NOT BY IT (Codex, #1205
  // 4400032918). A save that revised a group and added another has itself
  // changed the set this compares against, so its own identical retry after a
  // lost answer would be refused as "moved" and never reach the command that
  // recognises the retained key - freezing the draft until a reload. When a
  // submission already exists for this key the check is skipped and the
  // command decides: it returns the original, or refuses the key reused with
  // different content. A lookup that failed is not "no submission".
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
        // A READ THAT FAILED IS NOT A SET THAT MATCHES. Treating it as "no
        // change" would skip the guard exactly when the database is unhappy.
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
    // UNKNOWN IS NOT REJECTED. Collapsing the two here would discard the
    // distinction the query just preserved, one layer above it.
    return {
      ok: false,
      code: out.unresolved ? "unknown" : "rejected",
      error: out.error,
    };
  }
  // Like the identity write and Save: the submission bumped the block, and a reopened editor must not hold the old version.
  revalidatePath(`/clients/${input.clientId}/sessions/${input.sessionId}`);
  return {
    ok: true,
    submissionId: out.value.submissionId,
    captures: out.value.groups,
    written: out.value.readings,
    reused: out.value.reused,
    // From the command's own UPDATE ... RETURNING; none on a replay.
    ...(out.value.blockUpdatedAt ? { updatedAt: out.value.blockUpdatedAt } : {}),
  };
}

/** Everything recorded against one block, for the chart being edited. */
export async function readingsForBlockAction(input: {
  blockId: string;
  clientId: string;
  sessionId: string;
}): Promise<ReadingsRead> {
  const scope = await identity();
  // NOT SIGNED IN is a FAILURE, not an empty treatment. It reaches the same
  // surface as a failed query and must not read as "nothing recorded".
  if (!scope) return { ok: false, refused: "access" };
  // BEYOND THE REPORTED FINDING, and deliberately. Codex named the WRITE
  // path (#860 4297032712), but this read took a bare block id with no
  // lineage check either: the member-scoped SELECT policy admits any block
  // in the studio, so another client's recorded settings were readable by
  // id. That is the same hole pointed at a different verb, and leaving it
  // for a later round would mean knowingly shipping a clinical read with no
  // route binding.
  // TWO CHECKS, AND THEY ANSWER DIFFERENT QUESTIONS. This one authorizes the
  // ROUTE: that this session really is this client's, in this studio. It says
  // nothing about the block, which is exactly the mistake round 8 made here -
  // the check was added, the hole was reported closed, and the read still
  // filtered on an unbound block id (Codex, #860 4298457378).
  // A refused route is a DEFINITIVE refusal: the caller must not keep showing the old readings. A database error inside
  // the lineage lookup throws the same error, so this fails closed for access in that rare case too.
  try {
    await assertSessionForClient(scope.studioId, input.clientId, input.sessionId);
  } catch (e) {
    if (e instanceof SessionLineageError) return { ok: false, refused: "unavailable" };
    throw e;
  }
  const db = await machineDb();
  // ...and this one binds the BLOCK to that session, in the query.
  const got = await readingsForBlock(db, input.blockId, input.sessionId);
  // A FAILED READ IS REPORTED AS ONE.
  //
  // This returned `[]` on failure, and round 11's post-save refresh then
  // installed that empty list over the real history while leaving
  // `recordedSetupUnavailable` false — so a transient read failure made the
  // "Recorded this treatment" list VANISH right after a save, which is the
  // one message that invites a second immutable capture
  // (Codex, #860 4300759932).
  //
  // THAT IS ROUND 4'S CONFLATION, ONE LAYER DOWN. I fixed "a failed read
  // must not render as nothing recorded" in the component and then
  // reintroduced it in the action feeding the component. The `catch` I
  // wrote around the refresh could never fire, because this never threw.
  //
  // The caller decides what to do with a failure; this one's job is to stop
  // pretending there was none.
  if (!got.ok) return got.refused ? { ok: false, refused: got.refused } : { ok: false };

  // AND THE UNIT NAMES FOR WHAT CAME BACK (Codex, #860 4301669061).
  //
  // The refresh used to return readings alone, so a capture saved against a
  // unit that was not already in the loader's map arrived NAMELESS: the
  // history showed a new entry with no physical machine against it until a
  // reload. In a studio running two units of the same model that is the one
  // thing the entry is there to tell her, and after switching units and
  // saving again she has two unattributed captures.
  //
  // RESOLVED SERVER-SIDE for the same reason the loader does it: a RETIRED
  // unit is excluded from `listStudioMachines` in SQL, so nothing on the
  // client can name one, and a treatment recorded on a unit since taken out
  // of service is exactly the case that must still name it.
  const unitNames: Record<string, string> = {};
  const ids = got.value
    .map((r) => r.deviceId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length > 0) {
    const named = await machinesByIds(db, scope.studioId, ids);
    // A FAILED NAME LOOKUP IS NOT A FAILED READ. Losing the history is far
    // worse than an unnamed unit, so the readings are returned either way
    // and the caller MERGES, keeping whatever names it already had.
    if (named.ok) for (const m of named.value) unitNames[m.deviceId] = m.displayName;
  }
  return { ok: true, readings: got.value, unitNames };
}

/**
 * The outcome of reading what is recorded against a block.
 *
 * A DISCRIMINATED RESULT rather than an array, because the two cases that
 * an array conflates are exactly the two that matter clinically: "nothing
 * is recorded on this treatment" and "I could not find out". The second
 * must never render as the first.
 */
export type ReadingsRead =
  | {
      ok: true;
      readings: RecordedReading[];
      /**
       * Recorded unit id -> the studio's own name, for the readings above.
       *
       * PARTIAL BY DESIGN, and the caller must MERGE rather than replace:
       * this covers only the refreshed block, while the loader's map also
       * names the next-visit guidance and an unusable stored selection.
       * Replacing would name the new capture and un-name the prior setup.
       */
      unitNames: Record<string, string>;
    }
  /**
   * `refused`: the record must not be shown. "access" is a REAL access refusal (not signed in, insufficient privilege). "unavailable"
   * is a record that cannot be loaded for this route (a transient lineage error, or a block deleted in another tab): neutral wording.
   * Absent: a failed read that may be transient (the previous readings stay, with a note).
   */
  | { ok: false; refused?: "access" | "unavailable" };

/** The profiles a practitioner may pick in this studio right now. */
export async function listSelectableForCaller(): Promise<
  Array<{ deviceId: string; displayName: string; profile: MachineProfile; modes: string[] }>
> {
  const scope = await identity();
  if (!scope) return [];
  const db = await machineDb();
  const inventory = await listStudioDevices(db, scope.studioId);
  return selectableDevices(scope, inventory.devices, await offeredCatalogue(db, inventory.devices.map((d) => d.profileId))).map(
    ({ device, profile }) => ({
      deviceId: device.deviceId,
      displayName: device.displayName,
      profile,
      modes: activeModes(profile).map((m) => m.key),
    }),
  );
}

// ---------------------------------------------------------------------------
// A1b — DID MY SAVE COMMIT? The reconciliation read.
// ---------------------------------------------------------------------------

/**
 * What a resumed `area_op` resolves to.
 *
 * THREE OUTCOMES, NOT TWO, and the third is the point. "Found" and "not
 * found" are both ANSWERS; a read that failed is not an answer, and
 * collapsing it into "not found" would tell her nothing was saved when the
 * truth is unknown — the exact conflation that produces a duplicate clinical
 * record.
 */
export type AreaCreateClaimLookup =
  | { ok: true; found: true; blockId: string }
  | { ok: true; found: false }
  | { ok: false; error: string };

/**
 * Did the initial save carrying this key commit?
 *
 * WHY A READ AND NOT A RETRY (Codex, #922 4305312331, and the same gap found
 * independently while writing the e2e). After a reload the retry key survives
 * in the URL but the PAYLOAD does not — `draft` and `machineDraft` initialise
 * from fresh defaults. The key only ever reaches
 * `create_block_with_initial_setup` inside `initialSetup`, so a save with an
 * empty draft sends NO key at all, takes the ordinary create path, and makes
 * the duplicate the whole mechanism exists to prevent. And a hand-reconstructed
 * payload would have to match the stored digest BYTE FOR BYTE or 0223 refuses
 * it as a reused key — which is the "alter a clinical value to get past
 * suppression" shape, arriving from the other side.
 *
 * So the question after a reload is not "retry the save". It is "did my save
 * commit?", and the claim row answers that directly without a payload.
 *
 * THE GRANT FOR THIS ALREADY EXISTED. 0223 wrote
 * `grant select on public.treatment_area_create_claims to authenticated` with
 * `treatment_area_create_claims_member_select using (is_studio_member(studio_id))`,
 * and no application code read the table until now.
 *
 * IT READS THROUGH THE AUTHENTICATED CLIENT, never the service role, so that
 * policy is what scopes the row — the lookup cannot become a cross-studio
 * oracle for "does this session hold a claim under this key". The route's own
 * lineage is checked too, so a key cannot be probed against another client's
 * chart inside the same studio.
 */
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

  // A KEY WE DID NOT MINT IS NOT ANSWERED EITHER WAY. The client only ever
  // sends a value `readAreaOperationId` accepted, so a malformed one here
  // means the URL was crafted or corrupted. Returning "not found" would
  // invite a fresh save under a key whose history we cannot see; refusing
  // leaves her the choice, which is the safe direction.
  if (!isAreaOperationId(idempotencyKey)) {
    return { ok: false, error: "That save could not be identified." };
  }

  try {
    // The session must belong to BOTH this studio AND this route client, or
    // this would be reading another client's chart. Throws.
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
    // THE SESSION PREDICATE IS THE ROUTE BINDING, in the query rather than
    // in a separate check — the same shape every other consumer of a block id
    // here uses, and what machine-setting-draft.test.ts polices.
    .eq("session_id", sessionId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  // A FAILED READ IS NOT AN EMPTY RESULT. PostgREST reports both as a falsy
  // `data`, and treating them alike is how "we could not check" becomes
  // "nothing was saved".
  if (error) {
    return { ok: false, error: "That save could not be checked just now." };
  }
  if (!data) return { ok: true, found: false };
  return { ok: true, found: true, blockId: data.block_id as string };
}
