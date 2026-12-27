"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { SectionLabel } from "@/components/ui/section-label";
import { MachineFirstSetupPanel } from "./machine-first-setup-panel";
import { NO_PERSISTENCE } from "@/lib/machines/selection-store";
import { selectableDevices } from "@/lib/machines/selection";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { newAreaPreselect, preselectOnlyChoice } from "@/lib/machines/preselect";
import { useChartingView } from "@/components/charting-view-context";
import type { MachineSetupContext } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import type { ReusedMachineSetup } from "@/lib/machines/pending-setup";

export const RECORD_UNAVAILABLE_AFTER_SAVE_NOTICE =
  "Saved. This treatment record could not be loaded just now; reload to try again.";
export const ACCESS_REFUSED_AFTER_SAVE_NOTICE =
  "Saved. You no longer have access to this treatment record, so its readings are not shown.";
export const SAVED_REFRESH_FAILED_NOTE = "Saved. The latest readings couldn't be refreshed; reload to see them.";
export const SAVED_MACHINE_CANNOT_BE_CLEARED =
  "Choose another machine to change this one. A saved machine cannot be cleared.";

export const LEGACY_AREA_NATIVE_MACHINE_REFUSED =
  "This area already has Apilus xCell Pur readings. Add a new area to chart another machine.";

export type MachineFirstSetupConnectedProps = {
  readingsHost?: HTMLDivElement | null;
  modeHost?: HTMLDivElement | null;
  multiplexRequest?: { seq: number; want: boolean } | null;
  onMultiplexRoute?: (route: { deviceId: string } | null) => void;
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
  convertFromLegacy?: boolean;
  convertOffered?: boolean;
  parkStore?: { current: Map<string, import("./machine-setting-draft").ParkedSettingDraft> };
  load?: () => Promise<MachineSetupContext>;
  record?: MachineFirstSetupPanelRecord;
  settingDraftFrozen?: boolean;
  onIdentityWritePending?: (pending: boolean) => void;
  holdAutoSelect?: boolean;
  openOnMount?: boolean;
  soleMachine?: string | null;
  onSettingDraft?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onSettingDraft"]
  >;
  select?: (choice: {
    deviceId: string | null;
    modeKey: string | null;
    legacy?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  savedIdentity?: {
    profileId: string | null;
    deviceId: string | null;
    modeKey: string | null;
  } | null;
  reuse?: ReusedMachineSetup | null;
  reuseSeq?: number;
  onSavedDeviceChange?: (deviceId: string | null) => void;
  onKindChange?: NonNullable<
    Parameters<typeof MachineFirstSetupPanel>[0]["onKindChange"]
  >;
  onIdentityDraft?: (
    choice: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null,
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
  blockId: blockIdProp = null,
  convertFromLegacy = false,
  convertOffered = false,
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
  soleMachine = null,
  savedIdentity: savedIdentityProp = null,
  reuse = null,
  reuseSeq = 0,
  onKindChange,
  onSavedDeviceChange,
  onIdentityDraft,
  onChosenModel,
  blockVersion,
  onBlockVersion,
  legacyReadingsLocked = false,
  readingsHost,
  modeHost,
  multiplexRequest = null,
  onMultiplexRoute,
  multiplexLoadToken = null,
  onMultiplexSettled,
  onMultiplexOutcome,
  onPanelPresence,
}: MachineFirstSetupConnectedProps) {
  const blockId = convertFromLegacy ? null : blockIdProp;
  const identityAttemptRef = useRef<{ sig: string; key: string; choice: IdentityChoice } | null>(null);
  const [written, setWritten] = useState<NonNullable<MachineFirstSetupConnectedProps["savedIdentity"]> | null>(null);
  const savedIdentity = written ?? savedIdentityProp;
  const [ctx, setCtx] = useState<MachineSetupContext | null>(null);
  const [refreshFailedAfterSave, setRefreshFailedAfterSave] = useState(false);
  const [refusedAfterSave, setRefusedAfterSave] = useState<"access" | "unavailable" | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const isNewView = useChartingView() === "new";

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
  useEffect(() => {
    if (hasSavedIdentity && state === "idle" && ctx === null) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSavedIdentity]);
  useEffect(() => {
    if (openOnMount && !blockId && state === "idle" && ctx === null) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reuseSeq]);
  const soleText = isNewView && !blockId && !openOnMount ? soleMachine : null;
  const namesSole = ctx === null && soleText !== null;
  // Constraint: a name on the screen is a name in the record, so the only machine goes along with Save.
  useEffect(() => {
    if (!namesSole) return;
    onChosenModel?.(soleText);
    onKindChange?.("legacy");
    onIdentityDraft?.({ deviceId: null, modeKey: null, profileId: LEGACY_MACHINE_PROFILE_ID }, false);
    return () => {
      onChosenModel?.(null);
      onIdentityDraft?.(null, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesSole, reuseSeq]);
  const loadFailure = state === "failed" && (
    <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
      Your machines could not be loaded. The treatment fields below are
      unaffected and still save normally.
    </p>
  );
  if (!ctx && isNewView) {
    return (
      <section className="flex flex-col gap-1.5" data-testid="machine-first-trigger">
        <FieldLabel label="Machine">
          {soleText !== null ? (
            <p className="py-2 text-sm font-medium" data-testid="machine-single">{soleText}</p>
          ) : state === "loading" ? (
            <p className="py-2 text-sm text-fg-muted" role="status" data-testid="machine-loading">Loading…</p>
          ) : (
            <Button type="button" variant="secondary" size="sm" onClick={open} disabled={settingDraftFrozen} data-testid="machine-first-open">
              Choose machine
            </Button>
          )}
        </FieldLabel>
        {loadFailure}
      </section>
    );
  }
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
        {loadFailure}
      </section>
    );
  }

  const onRecord: MachineFirstSetupPanelRecord =
    record ??
    (async (input) => {
      const mod = await import(
        "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions"
      );
      setRefreshFailedAfterSave(false);
      setRefusedAfterSave(null);
      const out = await mod.recordSetupSubmissionAction({
        ...input,
        clientId,
        sessionId,
        expectedUpdatedAt: blockVersion ?? null,
      });
      if (out.ok && out.updatedAt) onBlockVersion?.(out.updatedAt);
      if (out.ok) {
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
                  unitNames: { ...prev.unitNames, ...fresh.unitNames },
                }
              : prev
            : prev,
        );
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
    const pref: { ok: boolean; error?: string } = { ok: true };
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

  const hasSaved = Boolean(savedIdentity && (savedIdentity.deviceId || savedIdentity.profileId));
  const hold = holdAutoSelect || reuse !== null;
  const newAreaLast = !hasSaved && !blockId && !hold ? (ctx.clientLastMachine ?? null) : null;
  const autoRemembered = hold ? null : (ctx.remembered ?? null);
  const freshArea = !hold && !hasSaved && !blockId && !newAreaLast && !autoRemembered && !ctx.manualMachineOnly;
  const onlyChoice =
    freshArea && ctx.scope
      ? newAreaPreselect(
          ctx.defaultMachine,
          preselectOnlyChoice(selectableDevices(ctx.scope, ctx.devices, ctx.catalogue.length > 0 ? ctx.catalogue : undefined), ctx.legacyMachine !== null, ctx.multiplexRoute !== null && ctx.legacyMachine !== null),
        )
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
      key={reuseSeq}
      scope={ctx.scope}
      devices={ctx.devices}
      initialDeviceId={newAreaLast ? newAreaLast.deviceId : (autoRemembered?.deviceId ?? null)}
      onlyChoice={onlyChoice}
      initialModeKey={newAreaLast ? newAreaLast.modeKey : (autoRemembered?.modeKey ?? null)}
      unavailableSelection={newAreaLast || hold || (hasSaved && !savedIdentity?.deviceId) ? null : ctx.rememberedUnavailable}
      suggestedMachine={reuse ? null : ctx.suggestedMachine}
      restoredSelection={
        savedIdentity?.deviceId
          ? { deviceId: savedIdentity.deviceId, modeKey: savedIdentity.modeKey ?? "" }
          : hasSaved || hold
            ? null
            : ctx.restoredSelection
      }
      legacyMachine={ctx.legacyMachine}
      reuse={reuse}
      singleMachineAsText={(openOnMount || soleText !== null) && !blockId && !reuse}
      multiplexRoute={ctx.multiplexRoute}
      multiplexRequest={ctx.multiplexRoute ? multiplexRequest : null}
      applyRequestOnMount={multiplexLoadToken !== null && multiplexLoadToken === multiplexRequest?.seq}
      onMultiplexOutcome={onMultiplexOutcome}
      readingsHost={readingsHost}
      modeHost={modeHost}
      nativeLocked={convertFromLegacy || (Boolean(blockId) && legacyReadingsLocked)}
      hideNativeLockedNote={convertFromLegacy}
      convertOffered={convertOffered}
      parkStore={parkStore}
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
