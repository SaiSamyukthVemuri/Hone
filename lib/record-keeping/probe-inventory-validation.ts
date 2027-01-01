import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { todayInTz } from "@/lib/booking/tz";
import { isUuid } from "@/lib/sessions/probe-lot-validation";

export type ProbeInventoryResolution =
  | {
      ok: true;
      probeInventoryItemId: string | null;
      probeLotNumber: string | null;
      linked: boolean;
    }
  | { ok: false; error: string };

export type ProbeInventoryInput = {
  probeInventoryItemId: string | null;
  probeKey: string | null;
  manualLotNumber: string | null;
  probeLotConfirmed: boolean;
  existingProbeKey?: string | null;
  existingInventoryItemId?: string | null;
  existingSnapshot?: string | null;
};

const LOT_MAX = 120;

export async function resolveProbeInventorySelection(
  supabase: SupabaseClient,
  studio: { id: string; timezone: string },
  input: ProbeInventoryInput,
): Promise<ProbeInventoryResolution> {
  const rawId = (input.probeInventoryItemId ?? "").trim();

  if (!rawId) {
    const manual = (input.manualLotNumber ?? "").trim().slice(0, LOT_MAX) || null;
    return {
      ok: true,
      probeInventoryItemId: null,
      probeLotNumber: manual,
      linked: false,
    };
  }

  if (!isUuid(rawId)) {
    return { ok: false, error: "That inventory lot reference is invalid." };
  }

  const chosenProbe = (input.probeKey ?? "").trim();
  if (!chosenProbe) {
    return {
      ok: false,
      error: "Choose a probe before linking an inventory lot.",
    };
  }

  const existingId = (input.existingInventoryItemId ?? "").trim();
  const existingProbe = (input.existingProbeKey ?? "").trim();
  if (
    existingId &&
    rawId === existingId &&
    existingProbe &&
    chosenProbe === existingProbe
  ) {
    return {
      ok: true,
      probeInventoryItemId: rawId,
      probeLotNumber: (input.existingSnapshot ?? "").trim() || null,
      linked: true,
    };
  }

  const { data, error } = await supabase
    .from("record_keeping_sterile_items")
    .select("id, studio_id, lot_number, probe_key, expiry_date, date_discarded, used_up_on")
    .eq("id", rawId)
    .eq("studio_id", studio.id)
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      error: "Could not verify that inventory lot. Please try again.",
    };
  }
  // Security: no row means missing or another studio's id hidden by RLS; reject, never use the client's text.
  if (!data) {
    return {
      ok: false,
      error: "That inventory lot isn't in your studio's inventory.",
    };
  }
  const itemProbe = ((data.probe_key as string | null) ?? "").trim();
  if (itemProbe !== chosenProbe) {
    return {
      ok: false,
      error: "That inventory lot is recorded for a different probe.",
    };
  }

  const lot = ((data.lot_number as string | null) ?? "").trim();
  if (!lot) {
    return { ok: false, error: "That inventory item has no lot number." };
  }

  const discardedOn = (data.date_discarded as string | null) ?? null;
  if (discardedOn != null && !input.probeLotConfirmed) {
    return {
      ok: false,
      error:
        "That inventory lot is recorded as discarded. Confirm the package to record it for a past treatment, or choose a current lot.",
    };
  }

  const usedUpOn = (data.used_up_on as string | null) ?? null;
  if (usedUpOn != null && !input.probeLotConfirmed) {
    return {
      ok: false,
      error:
        "That inventory lot is marked used up. Confirm the package to record it for a past treatment, or choose a current lot.",
    };
  }

  const expiry = (data.expiry_date as string | null) ?? null;
  const todayIso = todayInTz(studio.timezone);
  const isExpired = expiry != null && expiry < todayIso;
  if (isExpired && !input.probeLotConfirmed) {
    return {
      ok: false,
      error:
        "That inventory lot is expired. Confirm the package to record it for a past treatment, or choose an active lot.",
    };
  }

  return {
    ok: true,
    probeInventoryItemId: rawId,
    probeLotNumber: lot,
    linked: true,
  };
}
