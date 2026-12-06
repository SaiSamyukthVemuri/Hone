"use client";

import { isUnspecifiedDeviceId } from "@/lib/machines/unspecified-machine";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import { MachineFirstSetupPanel } from "./machine-first-setup-panel";
import { NO_PERSISTENCE } from "@/lib/machines/selection-store";
import { selectableDevices } from "@/lib/machines/selection";
import { preselectOnlyChoice } from "@/lib/machines/preselect";
import { useChartingView } from "@/components/charting-view-context";
import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";

// MPX-03 — the panel with its identity resolved on the server, ON DEMAND.
//
// WHY THIS LOADS ON A CLICK AND NOT ON MOUNT. The first version fired
// `loadMachineSetupContext()` from a `useEffect`, and two existing browser
// specs caught what that costs:
//
//   * e2e/repeat-client-fast-charting.spec.ts records EVERY server-action POST
//     to the session route and classifies any without an `idempotencyKey` as a
//     "source read", because its whole purpose is to prove that a retried
//     commit does not re-read the source. An on-mount context load is exactly
//     such a POST, so it polluted the sequence that test exists to protect.
//   * e2e/conditional-numbing-notes.spec.ts lost its save: an extra
//     server-action round trip racing the form's own commit on the same route.
//
// Both were real. Adding a silent round trip to a clinical form every time a
// practitioner opens a settings block is a regression whether or not a test
// notices, and the cheapest correct answer is not to make the request until
// she asks for the machine panel. Machine-first is preserved as an explicit
// step she takes BEFORE entering settings, which is if anything clearer than a
// panel that quietly populates itself.
//
// WHAT IT STILL DOES NOT DO. It sends no studio id and no practitioner id:
// those are ACTOR facts and the server derives them from the authenticated
// session on every call.
//
// It DOES send the route's client and session ids, and that is not a loophole
// in the sentence above. Which chart is open is a subject, not an authority
// claim, and the server authorizes the pair with `assertSessionForClient`
// before reading anything. Sending nothing at all was the actual bug: with no
// client in scope the prior-setup read fell back to the whole studio and could
// show another client's settings (Codex, 9c6fbbe5).

/** ONE refusal text for clearing a saved machine, wherever it is reached. */
export const RECORD_UNAVAILABLE_AFTER_SAVE_NOTICE =
  "Saved. This treatment record could not be loaded just now; reload to try again.";
export const ACCESS_REFUSED_AFTER_SAVE_NOTICE =
  "Saved. You no longer have access to this treatment record, so its readings are not shown.";
export const SAVED_REFRESH_FAILED_NOTE = "Saved. The latest readings couldn't be refreshed; reload to see them.";
export const PREFERENCE_NOT_REMEMBERED = "That machine was not remembered for your next visit.";
export const SAVED_MACHINE_CANNOT_BE_CLEARED =
  "Choose another machine to change this one. A saved machine cannot be cleared.";

/** ONE refusal text for a native machine on an area that already holds xCell Pur readings. */
export const LEGACY_AREA_NATIVE_MACHINE_REFUSED =
  "This area already has xCell Pur readings. Add a new area to chart another machine.";

export type MachineFirstSetupConnectedProps = {
  /** MultiPlex as a mode of the ONE xCell choice: the host form's Mode control asks here, and learns whether it may offer it. */
  multiplexReadingsHost?: HTMLDivElement | null;
  multiplexRequest?: { seq: number; want: boolean } | null;
  onMultiplexRoute?: (route: { deviceId: string } | null) => void;
  /** THE HOST'S LOADING TOKEN (lib/machines/multiplex-load.ts), or null. While it is set the panel makes sure a context WITH a MultiPlex route is loaded. */
  multiplexLoadToken?: number | null;
  /** The answer of the load that serves the host's CURRENT token (a joiner is answered under the token it joined with, read when the load settles). */
  onMultiplexSettled?: (token: number, result: "ok" | "no_route" | "error") => void;
  /** Exactly one of these per request the panel was asked to apply: the choice is applied, or it is refused (frozen, gated, not routable). */
  onMultiplexOutcome?: (token: number, outcome: "applied" | "not_applied") => void;
  /** Mounted / unmounted, so the host can end a load nobody is left to answer. */
  onPanelPresence?: (present: boolean) => void;
  /** The treatment block being charted, from the host form. */
  blockId?: string | null;
  /**
   * Route values from the host form, authorized on the server. Required for a
   * correct prior-setup read: without them it is not possible to ask "what did
   * THIS client last have", only the wrong question.
   */
  clientId: string;
  sessionId: string;
  /** The block version the host form holds, sent with a saved-area identity write. */
  blockVersion?: string | null;
  /** Called with the block's new version after THIS panel's own identity write. */
  onBlockVersion?: (updatedAt: string) => void;
  /**
   * The saved area already holds xCell Pur readings (the host's own test). A native machine is refused BEFORE the selector
   * moves or anything is written; the database refuses it too (0301). The legacy machine itself stays choosable.
   */
  legacyReadingsLocked?: boolean;
  /**
   * HON-8: a SAVED legacy area being switched to MultiPlex IN PLACE. The panel then behaves as it does for a NEW area (nothing is written on a pick; the
   * host's one Save carries the identity and readings), while the area's other native machines stay refused (`legacyReadingsLocked`). Never set for a
   * saved native area.
   */
  convertFromLegacy?: boolean;
  /** Host-owned store for typed native readings (see the panel). */
  parkStore?: { current: Map<string, import("./machine-setting-draft").ParkedSettingDraft> };
  /** Injected by tests; production uses the server action. */
  load?: () => Promise<MachineSetupContext>;
  /** Injected by tests; production uses the server action. */
  record?: MachineFirstSetupPanelRecord;
  /**
   * Collect settings in CREATE mode and hand them to the host form's save.
   *
   * Passed straight through to the panel. The host supplies it only when it
   * can actually carry them into its own Save - `block-setup-form.tsx` does,
   * through `initialSetup`.
   */
  /** Forwarded to the panel: the host's save is unresolved. */
  settingDraftFrozen?: boolean;
  /**
   * True while a SAVED area's machine choice is being written. The host holds its
   * own Save for that long: if the block save committed first, the identity write would be refused as stale
   * and the machine choice lost without a word.
   */
  onIdentityWritePending?: (pending: boolean) => void;
  /**
   * The practitioner already typed charting values on this NEW area. The panel then selects nothing by itself (no client-last,
   * remembered or restored machine), because a native pick clears those values.
   */
  holdAutoSelect?: boolean;
  /** A NEW area in a studio whose machine switches apply (0419): open the machine panel at once, so the studio default is shown without a click. */
  openOnMount?: boolean;
  onSettingDraft?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onSettingDraft"]
  >;
  /** Injected by tests; production uses the server action. */
  select?: (choice: {
    deviceId: string | null;
    modeKey: string | null;
    legacy?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  /**
   * The machine SAVED on this treatment area (migration 0301), read from the
   * block row the page already loaded. It is the record, and it wins over the
   * remembered preference and over a suggestion. When present, the panel opens
   * on it at once instead of waiting for a click, so a reopened area shows its
   * machine rather than an empty "Choose machine".
   */
  savedIdentity?: {
    profileId: string | null;
    deviceId: string | null;
    modeKey: string | null;
  } | null;
  /** Forwarded to the panel: which kind of machine is in force. */
  /** The saved machine after a successful identity write, so the host's MultiPlex state follows the record rather than the first prop. */
  onSavedDeviceChange?: (deviceId: string | null) => void;
  onKindChange?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onKindChange"]
  >;
  /**
   * CREATE MODE: the choice, handed to the host form so its Save writes the
   * area and the choice in one transaction. Null when nothing is chosen.
   */
  onIdentityDraft?: (
    choice: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null,
    /** True for a pick the practitioner made; false for one the panel resolved. */
    explicit: boolean,
  ) => void;
  /** Forwarded to the panel: the model of the unit now chosen, for the New view's "This visit" card. Display only. */
  onChosenModel?: (model: string | null) => void;
};

type MachineFirstSetupPanelRecord = NonNullable<
  Parameters<typeof MachineFirstSetupPanel>[0]["onRecord"]
>;

type IdentityChoice = { deviceId: string | null; modeKey: string | null; profileId: string | null };
type IdentityWriteOutcome =
  | { ok: true; updatedAt?: string; reused?: boolean; identity?: IdentityChoice }
  | { ok: false; code: string; error: string };
/** Same-key replays after an unconfirmed identity write, before the pick is reported as unconfirmed. */
export const IDENTITY_REPLAYS = 2;
export const IDENTITY_REPLAY_DELAY_MS = 300;
/**
 * Is the machine the database holds the one that was asked for? A registered unit is identified by DEVICE + MODE: the pick carries no
 * profile id (the unit's profile is derived on the server), so the record's reply always names one the pick did not, and comparing it
 * read every successful native change as a different choice. Only the existing workflow (no unit) is
 * identified by its profile.
 */
export function sameIdentityChoice(stored: IdentityChoice, asked: IdentityChoice): boolean {
  if (stored.deviceId !== null || asked.deviceId !== null) {
    return stored.deviceId === asked.deviceId && (stored.modeKey ?? null) === (asked.modeKey ?? null);
  }
  return (stored.profileId ?? null) === (asked.profileId ?? null);
}

const IDENTITY_SETTLED_DIFFERENTLY =
  "That choice was already settled as a different machine. The machine shown is the one that is saved.";
const IDENTITY_UNCONFIRMED =
  "We could not confirm that your machine choice was saved. The machine shown is the last one confirmed. Choose it again to settle it, or reload the page to see what is saved.";

/**
 * One recorder result, relayed to the entry.
 *
 * EXPORTED AND PURE so the chain can be driven by a test. It was an inline
 * ternary inside the component's `onRecord` closure, which nothing could
 * call — this repository has no jsdom — so the only evidence that the
 * outcome code survived this hop was a source scan. It did not survive it
 * (Codex, #860 4301771498), and the scan said it did.
 *
 * THE WHOLE JOB IS NOT LOSING ANYTHING. That sounds too small to name until
 * you count: five values in this lane have been computed correctly and
 * dropped at a hop exactly like this one.
 */
export function relayRecordResult(out: {
  ok: boolean;
  code?: string;
  error?: string;
  captures?: number;
  written?: number;
  reused?: boolean;
}): {
  ok: boolean;
  code?: string;
  error?: string;
  captures?: number;
  written?: number;
  reused?: boolean;
} {
  return out.ok
    ? {
        ok: true,
        captures: out.captures,
        written: out.written,
        reused: out.reused,
      }
    : { ok: false, code: out.code, error: out.error };
}

export function MachineFirstSetupConnected({
  blockId: blockIdProp = null,
  convertFromLegacy = false,
  parkStore,
  clientId,
  sessionId,
  load,
  select,
  record,
  onSettingDraft,
  settingDraftFrozen = false,
  onIdentityWritePending,
  holdAutoSelect = false,
  openOnMount = false,
  savedIdentity: savedIdentityProp = null,
  onKindChange,
  onSavedDeviceChange,
  onIdentityDraft,
  onChosenModel,
  blockVersion,
  onBlockVersion,
  legacyReadingsLocked = false,
  multiplexReadingsHost,
  multiplexRequest = null,
  onMultiplexRoute,
  multiplexLoadToken = null,
  onMultiplexSettled,
  onMultiplexOutcome,
  onPanelPresence,
}: MachineFirstSetupConnectedProps) {
  // In convert mode the panel is in CREATE mode: no block to record against; the host's Save writes the new area.
  const blockId = convertFromLegacy ? null : blockIdProp;
  // WHAT THIS AREA HAS PERSISTED, tracked from this panel's own successful
  // identity writes. The prop is the identity the page
  // loaded; an area that started with none and then recorded one here kept
  // reporting "none", so a later clear took the preference-only branch, said it
  // had worked, and left the saved identity in place.
  // THE PICK WHOSE ANSWER IS NOT KNOWN: its key and what it asked for, kept until a same-key retry settles it.
  const identityAttemptRef = useRef<{ sig: string; key: string; choice: IdentityChoice } | null>(null);
  const [written, setWritten] = useState<NonNullable<MachineFirstSetupConnectedProps["savedIdentity"]> | null>(null);
  const savedIdentity = written ?? savedIdentityProp;
  const [ctx, setCtx] = useState<MachineSetupContext | null>(null);
  // A CONFIRMED SAVE whose follow-up refresh of the recorded settings failed: the save stands, only the list is out of date.
  const [refreshFailedAfterSave, setRefreshFailedAfterSave] = useState(false);
  const [refusedAfterSave, setRefusedAfterSave] = useState<"access" | "unavailable" | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  // A hook: called here, before any early return, never conditionally. Read by the one-choice preselect below.
  const isNewView = useChartingView() === "new";

  // ONE LOAD IN FLIGHT. "Choose machine", a saved identity and a MultiPlex request all join it, so there is never a second load racing the first.
  // It reports nothing to the host by itself: the token effect below does, under the token current WHEN IT SETTLES.
  type LoadResult = "ok" | "no_route" | "error";
  const inflightRef = useRef<Promise<LoadResult> | null>(null);
  const ensureContext = useCallback((): Promise<LoadResult> => {
    if (inflightRef.current) return inflightRef.current;
    setState("loading");
    const p = (async (): Promise<LoadResult> => {
      try {
        const loader =
          load ??
          (async () => {
            const mod = await import(
              "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions"
            );
            return mod.loadMachineSetupContext({ clientId, sessionId, blockId });
          });
        const loaded = await loader();
        setCtx(loaded);
        // The host form's Mode control learns under which unit a saved area is recognised. A route-less answer is NEVER reported as "no route":
        // the pill the server offered stays, so a load that comes back route-less can be retried.
        if (loaded.multiplexRoute) onMultiplexRoute?.({ deviceId: loaded.multiplexRoute.deviceId });
        setState("idle");
        return loaded.multiplexRoute ? "ok" : "no_route";
      } catch {
        // Charting below is unaffected by a failed identity read, so this is
        // reported in place rather than escalated.
        setState("failed");
        return "error";
      } finally {
        inflightRef.current = null;
      }
    })();
    inflightRef.current = p;
    return p;
  }, [load, clientId, sessionId, blockId]);
  const open = useCallback(async (): Promise<boolean> => (await ensureContext()) !== "error", [ensureContext]);

  // THE HOST'S TOKEN IS THE ONLY THING THAT STARTS A MULTIPLEX LOAD. A good cached context (one WITH a route) is reused: the panel below then applies
  // the request and reports. Otherwise the load runs (or is joined) and its answer goes to the host under the token current at that moment, so a load
  // started for one token answers the next when the first was replaced while it ran; the host ignores any answer that is not its current token.
  const loadTokenRef = useRef(multiplexLoadToken);
  loadTokenRef.current = multiplexLoadToken;
  const settledRef = useRef(onMultiplexSettled);
  settledRef.current = onMultiplexSettled;
  useEffect(() => {
    if (multiplexLoadToken === null) return;
    if (ctx !== null && ctx.multiplexRoute) return;
    void ensureContext().then((result) => {
      const token = loadTokenRef.current;
      if (token !== null) settledRef.current?.(token, result);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiplexLoadToken]);
  const presenceRef = useRef(onPanelPresence);
  presenceRef.current = onPanelPresence;
  useEffect(() => {
    presenceRef.current?.(true);
    return () => presenceRef.current?.(false);
  }, []);

  // A SAVED CHOICE OPENS THE PANEL AT ONCE. Only an area that already carries
  // an identity does this, so the on-mount server action stays out of every
  // other charting path (the reason the load waits for a click elsewhere).
  const hasSavedIdentity = Boolean(
    savedIdentity && (savedIdentity.deviceId || savedIdentity.profileId),
  );
  // THE WRAPPER'S ONE EFFECT OPENS A SAVED MACHINE AND HAS NO CLEANUP. It used to also report "no draft, no unresolved save" to the host in its
  // cleanup, which ran whenever `hasSavedIdentity` changed (an identity write confirming) while the reading entry was still mounted, so the
  // host showed Saved and the leave guard went off over typed readings. The holds now live in the host's registry,
  // are written by their owners and removed only when the owner unmounts (draft-registry.tsx).
  useEffect(() => {
    if (hasSavedIdentity && state === "idle" && ctx === null) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSavedIdentity]);
  // THE STUDIO'S MACHINE SWITCHES APPLY (the page read them): a NEW area opens its panel once, on mount, so the default machine is shown at once.
  useEffect(() => {
    if (openOnMount && !blockId && state === "idle" && ctx === null) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!ctx) {
    return (
      <section
        className="flex flex-col gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900"
        data-testid="machine-first-trigger"
      >
        <SectionLabel as="h3" className="!text-neutral-700 dark:!text-neutral-300">
          Machine
        </SectionLabel>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Record which machine you are working on before entering its settings.
        </p>
        {/*
          THE SHARED PRIMITIVE, for the third time in this lane and the same
          reason each time. This was `text-xs py-1.5` with no minimum height -
          about 30px on a touch device, under DESIGN.md LAW 6's 44px floor -
          and it is the ONLY way into machine selection, so the one control a
          practitioner must hit on a phone was the one below the floor
          (Codex, #860 4296029615).
          Button's `sm` composes CONTROL_COMPACT_FINE_POINTER: the full 44px on
          every coarse pointer, relaxing to 32px only behind the repository's
          explicit `pointer-fine` gate. The mode pills were repaired this way
          after ebc69ff6 and the lesson is unchanged - the rule belongs in the
          primitive, because a call site can forget it, and call sites do.
        */}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={open}
          disabled={state === "loading" || settingDraftFrozen}
          data-testid="machine-first-open"
        >
          {state === "loading" ? "Loading…" : "Choose machine"}
        </Button>
        {state === "failed" && (
          <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
            Your machines could not be loaded. The treatment fields below are
            unaffected and still save normally.
          </p>
        )}
      </section>
    );
  }

  const onRecord: MachineFirstSetupPanelRecord =
    record ??
    (async (input) => {
      const mod = await import(
        "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions"
      );
      // THE WHOLE-SAVE COMMAND, not one call per group. The per-group action
      // is still exported and still correct for a single group recorded on its
      // own - that is why a capture made through it carries no submission id -
      // but the treatment form saves every group the practitioner entered, and
      // that has to be one atomic fact with one retry key.
      // THE ROUTE'S OWN IDS, added here rather than taken from the panel.
      // The panel knows which block it is charting; it does NOT get to say
      // whose chart that is. These come from this wrapper's props, which the
      // page supplied, and the server re-checks them against the studio it
      // derives for itself (Codex, #860 4297032712).
      setRefreshFailedAfterSave(false);
      setRefusedAfterSave(null);
      const out = await mod.recordSetupSubmissionAction({
        ...input,
        clientId,
        sessionId,
        expectedUpdatedAt: blockVersion ?? null,
      });
      if (out.ok && out.updatedAt) onBlockVersion?.(out.updatedAt);
      // WHAT IS RECORDED HAS CHANGED, SO RE-READ IT.
      //
      // `recordedSetup` was loaded once when this panel opened and never
      // refreshed, which cost two things (Codex, #860 4300386011):
      //
      //   1. THE SEED. The entry form restores its group identities from
      //      this snapshot on every mount. Save g1 and g2, switch machine
      //      or mode, switch back — the remount seeds from a snapshot that
      //      predates those captures, finds nothing, and falls back to a
      //      fresh g1. A change meant for g2 is then recorded as a g1
      //      revision: the identity defect again, on the save-then-switch-
      //      back path.
      //   2. THE SURFACE BELOW IT. "Recorded this treatment" also renders
      //      from this snapshot, so a capture she had just made was absent
      //      from the list that exists to stop her recording it twice.
      //
      // Both are the same staleness, so both are fixed by re-reading the
      // truth rather than by patching the seed. The SERVER is asked, not a
      // local tally: a client-side map of "what I just saved" would be a
      // second account of the record that can disagree with it, and an
      // absorbed retry (`reused`) writes nothing while still meaning those
      // groups exist.
      if (out.ok) {
        // A FAILED REFRESH KEEPS THE OLD SNAPSHOT AND SAYS SO.
        //
        // The first version of this installed whatever came back and
        // wrapped the call in a `catch`. The catch could not fire —
        // `readingsForBlockAction` returned `[]` on failure rather than
        // throwing — so a transient read failure REPLACED the history with
        // an empty list while `recordedSetupUnavailable` stayed false. The
        // list she relies on to avoid recording twice simply vanished,
        // right after a save (Codex, #860 4300759932).
        //
        // That is round 4's conflation one layer down: I fixed "a failed
        // read must not render as nothing recorded" in the component and
        // then rebuilt it in the data path feeding that component. The
        // action now reports failure explicitly, and this keeps the
        // PREVIOUS readings — which are still true, just one capture out of
        // date — and marks the surface unavailable so the copy says it
        // could not be refreshed.
        //
        // The save itself is untouched either way: it already committed,
        // and reporting it as failed here would manufacture the
        // lost-response defect.
        let fresh: Awaited<ReturnType<typeof mod.readingsForBlockAction>>;
        try {
          fresh = await mod.readingsForBlockAction({
            blockId: input.blockId,
            clientId,
            sessionId,
          });
        } catch {
          fresh = { ok: false };
        }
        setCtx((prev) =>
          prev
            ? fresh.ok
              ? {
                  ...prev,
                  recordedSetup: fresh.readings,
                  recordedSetupUnavailable: false,
                  // THE NAMES COME WITH THEM (Codex, #860 4301669061).
                  //
                  // Refreshing the captures and leaving the name map at its
                  // pre-save snapshot left a capture saved on a unit the
                  // loader had not already seen with NO physical machine
                  // against it until a reload - and in a studio running two
                  // units of one model, that attribution is the entry's
                  // whole purpose.
                  //
                  // MERGED, NOT REPLACED, and that is not a detail: the
                  // refresh re-reads only this BLOCK, while the loader's map
                  // also names the next-visit guidance and an unusable
                  // stored selection. Assigning `fresh.unitNames` would name
                  // the new capture and silently un-name the prior setup
                  // beside it - fixing one surface by breaking its
                  // neighbour, which is how two of this lane's earlier
                  // repairs went.
                  unitNames: { ...prev.unitNames, ...fresh.unitNames },
                }
              : prev
            : prev,
        );
        // A CONFIRMED SAVE KEEPS ITS "SAVED". The refresh runs only after the
        // save was confirmed, so a failed refresh used to replace the whole entry, the saved confirmation included, with "could not
        // be read just now", which is the notice for a failure when the panel OPENS and still is. Here the snapshot is kept
        // (still true, one capture out of date) and a plain note says so. Nothing is re-sent: the entry stays on its saved view.
        // FAIL CLOSED FOR ACCESS, GENTLE ONLY FOR A TRANSIENT ERROR. A definitive refusal (not signed in, or the record is no
        // longer this practitioner's) must not leave the old readings on screen, so the entry is replaced by the access notice.
        // NO HOLD IS RELEASED BY HAND HERE: a refused refresh replaces the panel, which unmounts the reading entry, and the entry removes its own
        // draft and unresolved flags from the host's registry (the save was confirmed, so neither is true any more).
        setRefusedAfterSave(!fresh.ok ? (fresh.refused ?? null) : null);
        setRefreshFailedAfterSave(!fresh.ok && !fresh.refused);
      }
      return relayRecordResult(out);
    });

  // The selection action the panel calls on every pick and on "Change
  // machine". Previously absent, which is why a choice never survived a
  // reload even though the store and the action were both correct.
  const selectMachineInner = async (choice: {
    deviceId: string | null;
    modeKey: string | null;
    legacy?: boolean;
  }) => {
    // A SAVED IDENTITY IS CHANGED TO ANOTHER MACHINE, NOT CLEARED: there is no
    // command that clears one. Refused up front and consistently, before the
    // preference is touched, so nothing reports success for a clear that did not
    // happen.
    if (
      blockId &&
      choice.deviceId === null &&
      !choice.legacy &&
      savedIdentity &&
      (savedIdentity.deviceId || savedIdentity.profileId)
    ) {
      return { ok: false, error: SAVED_MACHINE_CANNOT_BE_CLEARED, reverted: true };
    }
    // A SAVED AREA WITH xCell Pur READINGS TAKES NO NATIVE MACHINE: refused here, before the preference or the record is
    // touched (the panel does not move on a reverted refusal), and again by the database.
    if (blockId && legacyReadingsLocked && !choice.legacy && choice.deviceId !== null) {
      return { ok: false, error: LEGACY_AREA_NATIVE_MACHINE_REFUSED, reverted: true };
    }
    const mod = await import(
      "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions"
    );
    const legacyProfile = choice.legacy ? (ctx.legacyMachine?.profileId ?? null) : null;
    const chosen =
      choice.deviceId !== null || legacyProfile !== null
        ? { deviceId: choice.deviceId, modeKey: choice.modeKey, profileId: legacyProfile }
        : null;
    // THE RECORD FIRST, FOR A SAVED AREA: this area's own machine is written now, and a refusal (the database
    // refuses a native machine on an area with xCell Pur readings the page did not know about, or a stale tab) must leave the
    // remembered preference where it was, not move it to a machine this area cannot take. A new area carries the choice into
    // the host's Save instead (one transaction).
    if (blockId && chosen !== null) {
      // A WRITE WHOSE ANSWER WAS LOST IS SETTLED BY ITS KEY, NOT REPORTED AS REVERTED. Each pick has ONE key,
      // reused by every retry of it; the database answers a same-key retry from its receipt with the version THAT write produced
      // and the identity it recorded (never the block's current version: a colleague's later edit must still conflict, N-8).
      let version = blockVersion ?? null;
      // WHAT THIS CALL HAS ADOPTED: the machine the database now holds because of a write settled here. Any refusal that follows it must
      // hand it to the panel as the fallback, or the panel keeps showing the machine from BEFORE the call.
      let adopted: IdentityChoice | null = null;
      const revertedTo = (error: string) => ({
        ok: false as const,
        error,
        reverted: true as const,
        ...(adopted
          ? {
              fallback: {
                deviceId: adopted.deviceId,
                modeKey: adopted.modeKey,
                legacy: adopted.deviceId === null && adopted.profileId !== null,
              },
            }
          : {}),
      });
      const adopt = (out: Extract<IdentityWriteOutcome, { ok: true }>, fallback: IdentityChoice) => {
        const stored = out.identity ?? fallback;
        setWritten({ profileId: stored.profileId, deviceId: stored.deviceId, modeKey: stored.modeKey });
        onSavedDeviceChange?.(stored.deviceId ?? null);
        adopted = { profileId: stored.profileId, deviceId: stored.deviceId, modeKey: stored.modeKey };
        if (out.updatedAt) {
          version = out.updatedAt;
          onBlockVersion?.(out.updatedAt);
        }
        identityAttemptRef.current = null;
      };
      const write = async (c: IdentityChoice, key: string): Promise<IdentityWriteOutcome> => {
        for (let attempt = 0; ; attempt += 1) {
          let out: IdentityWriteOutcome;
          try {
            out = await mod.recordBlockMachineIdentityAction({
              clientId,
              sessionId,
              blockId,
              deviceId: c.deviceId,
              modeKey: c.modeKey,
              profileId: c.profileId,
              expectedUpdatedAt: version,
              idempotencyKey: key,
            });
          } catch {
            out = { ok: false, code: "unknown", error: IDENTITY_UNCONFIRMED };
          }
          if (out.ok || out.code !== "unknown" || attempt >= IDENTITY_REPLAYS) return out;
          await new Promise((resolve) => setTimeout(resolve, IDENTITY_REPLAY_DELAY_MS));
        }
      };
      const sig = `${chosen.deviceId ?? ""}|${chosen.modeKey ?? ""}|${chosen.profileId ?? ""}`;
      const earlier = identityAttemptRef.current;
      // A DIFFERENT PICK WHILE AN EARLIER ONE IS UNCONFIRMED: settle the earlier one first, so this pick is written against the
      // version that write produced (or not at all), never against a version the earlier write has already moved.
      if (earlier && earlier.sig !== sig) {
        const settled = await write(earlier.choice, earlier.key);
        if (settled.ok) adopt(settled, earlier.choice);
        else if (settled.code === "unknown") return revertedTo(IDENTITY_UNCONFIRMED);
        else identityAttemptRef.current = null;
      }
      const attempt = identityAttemptRef.current ?? { sig, key: globalThis.crypto.randomUUID(), choice: chosen };
      const saved = await write(chosen, attempt.key);
      if (!saved.ok) {
        // Unconfirmed: keep the key, so asking again is answered from the receipt (or writes once). Definitive: nothing was written.
        identityAttemptRef.current = saved.code === "unknown" ? attempt : null;
        return revertedTo(saved.code === "unknown" ? IDENTITY_UNCONFIRMED : saved.error);
      }
      adopt(saved, chosen);
      // THE ANSWER IS FOR A DIFFERENT MACHINE THAN WAS ASKED (a replay answered from another pick's receipt): the panel must show what
      // the database holds, not what was clicked.
      const got = adopted as IdentityChoice | null;
      if (got && !sameIdentityChoice(got, chosen)) {
        return revertedTo(IDENTITY_SETTLED_DIFFERENTLY);
      }
    }
    // THE PREFERENCE (a suggestion for the next visit) is written only for a
    // native unit; choosing the existing workflow leaves it alone.
    let pref: { ok: boolean; error?: string } = { ok: true };
    // the "Machine not specified" placeholder is never a remembered preference (and picking it leaves the remembered unit alone).
    const choseUnspecified =
      choice.deviceId !== null &&
      (isUnspecifiedDeviceId(choice.deviceId) || ctx.devices.some((d) => d.deviceId === choice.deviceId && d.isUnspecified === true));
    if (!choice.legacy && !choseUnspecified) {
      // A THROW IS NOT A REVERT. For a saved area the record was committed above; a preference request that
      // throws (a transport error) says nothing about it, so the committed choice stays and only a quiet note is shown.
      try {
        const out =
          choice.deviceId === null
            ? await mod.clearMachineSelectionAction()
            : await mod.rememberMachineSelectionAction({
                deviceId: choice.deviceId,
                modeKey: choice.modeKey,
              });
        pref = out.ok ? { ok: true } : { ok: false, error: out.error };
      } catch {
        pref = { ok: false, error: PREFERENCE_NOT_REMEMBERED };
      }
    }
    if (!blockId) {
      onIdentityDraft?.(chosen, true);
      return pref;
    }
    if (chosen === null) {
      return savedIdentity && (savedIdentity.deviceId || savedIdentity.profileId)
        ? { ok: false, error: SAVED_MACHINE_CANNOT_BE_CLEARED, reverted: true }
        : pref;
    }
    return pref;
  };

  // A SAVED AREA'S PICK IS A WRITE AGAINST THE BLOCK'S VERSION: hold the host's Save for its whole duration,
  // including the preference write before it. A new area writes nothing here (its pick rides the host's Save).
  const onSelectMachine = async (choice: { deviceId: string | null; modeKey: string | null; legacy?: boolean }) => {
    if (!blockId) return selectMachineInner(choice);
    onIdentityWritePending?.(true);
    try {
      return await selectMachineInner(choice);
    } finally {
      onIdentityWritePending?.(false);
    }
  };

  // A NEW AREA STARTS ON THIS CLIENT's LAST MACHINE when there is one: the previous machine is
  // the client's, not the practitioner's last pick anywhere. The remembered preference is the fallback, and
  // an area that already has a saved identity is never touched.
  const hasSaved = Boolean(savedIdentity && (savedIdentity.deviceId || savedIdentity.profileId));
  // EVERY AREA WITHOUT A SAVED UNIT: an area with no entered or persisted legacy settings opens as before.
  // ONE PREDICATE FOR EVERY AUTOMATIC SOURCE: client-last, the remembered preference, the loader's
  // restored selection and the remembered-unavailable note are read ONLY through `hold`, on EVERY area. It used to be new areas only
  // (`&& !blockId`), so an existing area with legacy settings entered auto-selected the remembered native machine and the kind switch
  // cleared them. A SAVED unit still wins first (below), and an EXPLICIT pick is not a source: it clears, and panel and host agree.
  const hold = holdAutoSelect;
  const newAreaLast = !hasSaved && !blockId && !hold ? (ctx.clientLastMachine ?? null) : null;
  const autoRemembered = hold ? null : (ctx.remembered ?? null);
  // THE ONE-CHOICE PRESELECT: New view only, a NEW area only, and only when nothing else would choose (no saved unit, no client-last, no
  // remembered machine, nothing held; the panel also ignores it when a restored or remembered-unavailable selection exists). Read once at mount by the panel's initial state, so a
  // later view switch or re-render never changes a selection. A display default: it saves nothing.
  // THE STUDIO DEFAULT (owner's switches, 0419) is the lowest-priority preselect for the same NEW area, in either view; null when the switches
  // do not apply, so a studio without them opens exactly as before.
  const freshArea = !hold && !hasSaved && !blockId && !newAreaLast && !autoRemembered;
  const onlyChoice =
    freshArea && ctx.scope
      ? ((isNewView ? preselectOnlyChoice(selectableDevices(ctx.scope, ctx.devices, ctx.catalogue.length > 0 ? ctx.catalogue : undefined), ctx.legacyMachine !== null, ctx.multiplexRoute !== null && ctx.legacyMachine !== null) : null) ??
        ctx.defaultMachine ??
        null)
      : null;

  if (refusedAfterSave) {
    return (
      <p className="text-sm text-amber-800" role="alert" data-testid={refusedAfterSave === "access" ? "machine-access-refused" : "machine-record-unavailable"}>
        {refusedAfterSave === "access" ? ACCESS_REFUSED_AFTER_SAVE_NOTICE : RECORD_UNAVAILABLE_AFTER_SAVE_NOTICE}
      </p>
    );
  }

  return (
    <>
    <MachineFirstSetupPanel
      scope={ctx.scope}
      devices={ctx.devices}
      initialDeviceId={newAreaLast ? newAreaLast.deviceId : (autoRemembered?.deviceId ?? null)}
      onlyChoice={onlyChoice}
      // The remembered MODE, which the loader has always resolved and which
      // nothing forwarded - so the panel silently used each profile's first
      // active mode and recorded against the wrong field contract.
      initialModeKey={newAreaLast ? newAreaLast.modeKey : (autoRemembered?.modeKey ?? null)}
      // The server resolved the stored selection; when it is not usable the
      // panel shows nothing chosen and states the reason, rather than an
      // empty picker beside a claim that a machine is remembered.
      // A valid client-last machine WINS over an unavailable remembered preference:
      // the stale preference is only stated when nothing better was chosen for this new area.
      // An area SAVED AS THE EXISTING WORKFLOW states no remembered-unavailable note either: the note is about the
      // practitioner's preference, not this area, and beside the legacy option it reads as if the area's machine were retired.
      unavailableSelection={newAreaLast || hold || (hasSaved && !savedIdentity?.deviceId) ? null : ctx.rememberedUnavailable}
      // The unit this client's last setup used, offered (not selected) when
      // nothing is remembered. Forwarded here or it is inert in the real route.
      suggestedMachine={ctx.suggestedMachine}
      // A reopened visit's last saved unit and mode. Forwarded here or it is
      // inert in the real route.
      // WHICH UNIT AND MODE OPEN, ONE PRECEDENCE. Three sources decide it: the area's SAVED identity (this prop),
      // the loader's restored selection (the client's last saved unit) and the practitioner's remembered preference (initialDeviceId /
      // initialModeKey above). A SAVED UNIT ALWAYS WINS, and it is never replaced by another machine: a saved unit with a NULL mode (a
      // supported state: checkDeviceChoice and both identity RPCs allow it) used to fall through to the restored or remembered machine,
      // whose reading form then saved against an identity nobody chose. It now opens on its own unit with the mode UNSET, which the panel
      // shows as "choose a mode" (an empty key is its existing set-but-not-offered state) and mounts no reading form for.
      // Only an area with no saved unit consults the restored selection, and a held new area consults nothing.
      restoredSelection={
        savedIdentity?.deviceId
          ? { deviceId: savedIdentity.deviceId, modeKey: savedIdentity.modeKey ?? "" }
          : hasSaved || hold
            ? null
            : ctx.restoredSelection
      }
      // The existing workflow as a choice in THE selector, and whether this
      // area was saved as it.
      legacyMachine={ctx.legacyMachine}
      multiplexRoute={ctx.multiplexRoute}
      // THE PANEL ACTS ON A REQUEST ONLY ONCE THE CONTEXT CARRIES A ROUTE. A route-less context (a failed read of the contract) is not a reason to refuse
      // the request: the host retries the load and the request is applied when the context that has a route arrives, under the same token.
      multiplexRequest={ctx.multiplexRoute ? multiplexRequest : null}
      applyRequestOnMount={multiplexLoadToken !== null && multiplexLoadToken === multiplexRequest?.seq}
      onMultiplexOutcome={onMultiplexOutcome}
      multiplexReadingsHost={multiplexReadingsHost}
      nativeLocked={convertFromLegacy || (Boolean(blockId) && legacyReadingsLocked)}
      hideNativeLockedNote={convertFromLegacy}
      parkStore={parkStore}
      // THE SAVED UNIT, from the area's own record: not from the panel's current pick, which can be a remembered
      // preference on an area that never saved an identity.
      savedDeviceId={blockId ? (savedIdentity?.deviceId ?? null) : null}
      savedModeKey={blockId ? (savedIdentity?.modeKey ?? null) : null}
      initialLegacyChosen={
        (savedIdentity?.deviceId == null && savedIdentity?.profileId != null) ||
        Boolean(newAreaLast?.legacy)
      }
      onKindChange={onKindChange}
      // A machine the panel resolves on its own is carried too (create mode),
      // so what is shown is what Save records. Not marked as an edit.
      onResolvedChoice={
        blockId || !onIdentityDraft
          ? undefined
          : (c) =>
              onIdentityDraft(
                c
                  ? {
                      deviceId: c.deviceId,
                      modeKey: c.modeKey,
                      profileId: c.legacy ? (ctx.legacyMachine?.profileId ?? null) : null,
                    }
                  : null,
                false,
              )
      }
      inventoryReason={ctx.inventoryReason}
      rolloutNotice={ctx.rolloutNotice}
      onChosenModel={onChosenModel}
      persistence={ctx.persistence ?? NO_PERSISTENCE}
      // The catalogue is whatever the SERVER resolved, so the synthetic demo
      // profile reaches the client only when the server's gate allowed it.
      catalogue={ctx.catalogue.length > 0 ? ctx.catalogue : undefined}
      canManageMachines={ctx.canManageMachines}
      priorSetup={ctx.priorSetup}
      // The names for those recorded units. Resolved on the server, because
      // only the server can see a RETIRED unit. Omitting this left the panel
      // with its default empty map in the real route, so the whole lookup was
      // inert in production while the direct-render tests passed - they supply
      // the prop themselves and so cannot see a wiring gap
      // (Codex, 2351742d).
      unitNames={ctx.unitNames}
      // WHAT IS ALREADY RECORDED against this block. Forwarded here, which is
      // the step that was missing for `priorUnitNames` and the remembered
      // mode: both existed in the loader, the props and the panel's own
      // forwarding, and died HERE, so the feature was inert in production
      // while every direct-render test passed (Codex, 2351742d and 15cc6c99).
      // The context-forwarding guard in
      // tests/components/machine-first-setup-panel.test.ts derives the field
      // list from MachineSetupContext's own declaration, so this line is not
      // optional - omitting it fails that test.
      recordedSetup={ctx.recordedSetup}
      // AND ITS FAILURE STATE, which is a separate field precisely so it
      // cannot be inferred from an empty list. The guard above caught this
      // line missing the moment the field joined MachineSetupContext - a
      // third instance of the defect its comment describes, found by the test
      // rather than in review (Codex, #860 4290452722).
      // THE GUARD CAUGHT THIS ONE TOO. `priorSetupUnavailable` joined
      // MachineSetupContext and was not forwarded — the fourth time the
      // context-forwarding test has found a field that existed in the
      // loader, the type and the panel's props and died on this line,
      // leaving the feature inert in the real route while every
      // direct-render test passed (Codex, 2351742d, 15cc6c99, #860
      // 4290452722).
      priorSetupUnavailable={ctx.priorSetupUnavailable}
      recordedSetupUnavailable={ctx.recordedSetupUnavailable}
      submissionBlocked={refreshFailedAfterSave}
      blockId={blockId}
      // CREATE MODE. Forwarded rather than recreated here, and the
      // context-forwarding guard cannot see this one because it is not a
      // context field - so it is pinned by its own source assertion in
      // tests/components/machine-first-setup-panel.test.ts.
      onSettingDraft={onSettingDraft}
      // FORWARDED. Five values in this lane have been computed correctly and
      // dropped at a hop exactly like this one.
      settingDraftFrozen={settingDraftFrozen}
      onSelectMachine={select ?? onSelectMachine}
      onRecord={onRecord}
    />
    {refreshFailedAfterSave ? (
      <p className="text-sm text-amber-800" role="status" data-testid="machine-saved-refresh-note">
        {SAVED_REFRESH_FAILED_NOTE}
      </p>
    ) : null}
    </>
  );
}
