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

export const RECORD_UNAVAILABLE_AFTER_SAVE_NOTICE =
  "Saved. This treatment record could not be loaded just now; reload to try again.";
export const ACCESS_REFUSED_AFTER_SAVE_NOTICE =
  "Saved. You no longer have access to this treatment record, so its readings are not shown.";
export const SAVED_REFRESH_FAILED_NOTE = "Saved. The latest readings couldn't be refreshed; reload to see them.";
export const PREFERENCE_NOT_REMEMBERED = "That machine was not remembered for your next visit.";
export const SAVED_MACHINE_CANNOT_BE_CLEARED =
  "Choose another machine to change this one. A saved machine cannot be cleared.";

export const LEGACY_AREA_NATIVE_MACHINE_REFUSED =
  "This area already has xCell Pur readings. Add a new area to chart another machine.";

export type MachineFirstSetupConnectedProps = {
  multiplexReadingsHost?: HTMLDivElement | null;
  multiplexRequest?: { seq: number; want: boolean } | null;
  onMultiplexRoute?: (route: { deviceId: string } | null) => void;
  /** THE HOST'S LOADING TOKEN (lib/machines/multiplex-load.ts), or null. While it is set the panel makes sure a context WITH a MultiPlex route is loaded. */
  multiplexLoadToken?: number | null;
  onMultiplexSettled?: (token: number, result: "ok" | "no_route" | "error") => void;
  onMultiplexOutcome?: (token: number, outcome: "applied" | "not_applied") => void;
  onPanelPresence?: (present: boolean) => void;
  blockId?: string | null;
  clientId: string;
  sessionId: string;
  blockVersion?: string | null;
  onBlockVersion?: (updatedAt: string) => void;
  legacyReadingsLocked?: boolean;
  load?: () => Promise<MachineSetupContext>;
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
  onIdentityWritePending?: (pending: boolean) => void;
  holdAutoSelect?: boolean;
  onSettingDraft?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onSettingDraft"]
  >;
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
  onSavedDeviceChange?: (deviceId: string | null) => void;
  onKindChange?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onKindChange"]
  >;
  onIdentityDraft?: (
    choice: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null,
    /** True for a pick the practitioner made; false for one the panel resolved. */
    explicit: boolean,
  ) => void;
  onChosenModel?: (model: string | null) => void;
};

type MachineFirstSetupPanelRecord = NonNullable<
  Parameters<typeof MachineFirstSetupPanel>[0]["onRecord"]
>;

type IdentityChoice = { deviceId: string | null; modeKey: string | null; profileId: string | null };
type IdentityWriteOutcome =
  | { ok: true; updatedAt?: string; reused?: boolean; identity?: IdentityChoice }
  | { ok: false; code: string; error: string };
export const IDENTITY_REPLAYS = 2;
export const IDENTITY_REPLAY_DELAY_MS = 300;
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
  blockId = null,
  clientId,
  sessionId,
  load,
  select,
  record,
  onSettingDraft,
  settingDraftFrozen = false,
  onIdentityWritePending,
  holdAutoSelect = false,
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
  const identityAttemptRef = useRef<{ sig: string; key: string; choice: IdentityChoice } | null>(null);
  const [written, setWritten] = useState<NonNullable<MachineFirstSetupConnectedProps["savedIdentity"]> | null>(null);
  const savedIdentity = written ?? savedIdentityProp;
  const [ctx, setCtx] = useState<MachineSetupContext | null>(null);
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
        if (loaded.multiplexRoute) onMultiplexRoute?.({ deviceId: loaded.multiplexRoute.deviceId });
        setState("idle");
        return loaded.multiplexRoute ? "ok" : "no_route";
      } catch {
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

  const selectMachineInner = async (choice: {
    deviceId: string | null;
    modeKey: string | null;
    legacy?: boolean;
  }) => {
    if (
      blockId &&
      choice.deviceId === null &&
      !choice.legacy &&
      savedIdentity &&
      (savedIdentity.deviceId || savedIdentity.profileId)
    ) {
      return { ok: false, error: SAVED_MACHINE_CANNOT_BE_CLEARED, reverted: true };
    }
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
      let version = blockVersion ?? null;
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
      if (earlier && earlier.sig !== sig) {
        const settled = await write(earlier.choice, earlier.key);
        if (settled.ok) adopt(settled, earlier.choice);
        else if (settled.code === "unknown") return revertedTo(IDENTITY_UNCONFIRMED);
        else identityAttemptRef.current = null;
      }
      const attempt = identityAttemptRef.current ?? { sig, key: globalThis.crypto.randomUUID(), choice: chosen };
      const saved = await write(chosen, attempt.key);
      if (!saved.ok) {
        identityAttemptRef.current = saved.code === "unknown" ? attempt : null;
        return revertedTo(saved.code === "unknown" ? IDENTITY_UNCONFIRMED : saved.error);
      }
      adopt(saved, chosen);
      const got = adopted as IdentityChoice | null;
      if (got && !sameIdentityChoice(got, chosen)) {
        return revertedTo(IDENTITY_SETTLED_DIFFERENTLY);
      }
    }
    let pref: { ok: boolean; error?: string } = { ok: true };
    // the "Machine not specified" placeholder is never a remembered preference (and picking it leaves the remembered unit alone).
    const choseUnspecified =
      choice.deviceId !== null &&
      (isUnspecifiedDeviceId(choice.deviceId) || ctx.devices.some((d) => d.deviceId === choice.deviceId && d.isUnspecified === true));
    if (!choice.legacy && !choseUnspecified) {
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
  const hold = holdAutoSelect;
  const newAreaLast = !hasSaved && !blockId && !hold ? (ctx.clientLastMachine ?? null) : null;
  const autoRemembered = hold ? null : (ctx.remembered ?? null);
  const onlyChoice =
    isNewView && !hold && !hasSaved && !blockId && !newAreaLast && !autoRemembered && ctx.scope
      ? preselectOnlyChoice(selectableDevices(ctx.scope, ctx.devices, ctx.catalogue.length > 0 ? ctx.catalogue : undefined), ctx.legacyMachine !== null, ctx.multiplexRoute !== null && ctx.legacyMachine !== null)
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
      initialModeKey={newAreaLast ? newAreaLast.modeKey : (autoRemembered?.modeKey ?? null)}
      // The server resolved the stored selection; when it is not usable the
      // panel shows nothing chosen and states the reason, rather than an
      // empty picker beside a claim that a machine is remembered.
      // A valid client-last machine WINS over an unavailable remembered preference:
      // the stale preference is only stated when nothing better was chosen for this new area.
      // An area SAVED AS THE EXISTING WORKFLOW states no remembered-unavailable note either: the note is about the
      // practitioner's preference, not this area, and beside the legacy option it reads as if the area's machine were retired.
      unavailableSelection={newAreaLast || hold || (hasSaved && !savedIdentity?.deviceId) ? null : ctx.rememberedUnavailable}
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
      legacyMachine={ctx.legacyMachine}
      multiplexRoute={ctx.multiplexRoute}
      multiplexRequest={ctx.multiplexRoute ? multiplexRequest : null}
      applyRequestOnMount={multiplexLoadToken !== null && multiplexLoadToken === multiplexRequest?.seq}
      onMultiplexOutcome={onMultiplexOutcome}
      multiplexReadingsHost={multiplexReadingsHost}
      nativeLocked={Boolean(blockId) && legacyReadingsLocked}
      savedDeviceId={blockId ? (savedIdentity?.deviceId ?? null) : null}
      savedModeKey={blockId ? (savedIdentity?.modeKey ?? null) : null}
      initialLegacyChosen={
        (savedIdentity?.deviceId == null && savedIdentity?.profileId != null) ||
        Boolean(newAreaLast?.legacy)
      }
      onKindChange={onKindChange}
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
      catalogue={ctx.catalogue.length > 0 ? ctx.catalogue : undefined}
      canManageMachines={ctx.canManageMachines}
      priorSetup={ctx.priorSetup}
      unitNames={ctx.unitNames}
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
      onSettingDraft={onSettingDraft}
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
