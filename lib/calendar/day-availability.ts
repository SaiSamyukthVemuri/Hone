import type { StudioAvailabilityDefault, StudioAvailabilityOverride } from "@/lib/types/database";
import { computeEffectiveOverrides, computeEffectiveWeek } from "@/lib/booking/practitioner-availability";

type Window = { is_open: boolean; open_time: string | null; close_time: string | null };
type ScopedDefault = StudioAvailabilityDefault & { practitioner_id?: string | null };
type ScopedOverride = StudioAvailabilityOverride & { practitioner_id?: string | null };

export function resolveCalendarDayAvailability(args: {
  date: string;
  dayOfWeek: number;
  defaults: ReadonlyArray<ScopedDefault>;
  overrides: ReadonlyArray<ScopedOverride>;
  capacityEnabled: boolean;
  activePractitionerIds: ReadonlyArray<string>;
}): {
  availability: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
  closedDay: boolean;
  hoursVary: boolean;
} {
  const { date, dayOfWeek, defaults, overrides, capacityEnabled } = args;
  const effective = (practitionerId: string | null): Window =>
    effectiveWindow(date, dayOfWeek, defaults, overrides, practitionerId);
  const ids = [...new Set(args.activePractitionerIds)];
  if (capacityEnabled && ids.length === 0) {
    return { availability: null, closedDay: false, hoursVary: false };
  }
  const commonId = capacityEnabled ? ids[0] : null;
  const shared = effective(commonId);
  if (capacityEnabled) {
    for (const id of ids.slice(1)) {
      const personal = effective(id);
      const agrees = shared.is_open === personal.is_open && (!shared.is_open || (
        shared.open_time === personal.open_time && shared.close_time === personal.close_time
      ));
      if (!agrees) return { availability: null, closedDay: false, hoursVary: true };
    }
  }
  const configured = windowConfigured(date, dayOfWeek, defaults, overrides, commonId);
  return {
    availability: configured ? { isOpen: shared.is_open, openTime: shared.open_time, closeTime: shared.close_time } : null,
    closedDay: !shared.is_open,
    hoursVary: false,
  };
}

function effectiveWindow(
  date: string,
  dayOfWeek: number,
  defaults: ReadonlyArray<ScopedDefault>,
  overrides: ReadonlyArray<ScopedOverride>,
  practitionerId: string | null,
): Window {
  const studioDefaults = defaults.filter((row) => row.practitioner_id == null);
  const studioOverrides = overrides.filter((row) => row.practitioner_id == null);
  const personalDefaults = practitionerId ? defaults.filter((row) => row.practitioner_id === practitionerId) : null;
  const personalOverrides = practitionerId ? overrides.filter((row) => row.practitioner_id === practitionerId) : null;
  return computeEffectiveOverrides(studioOverrides, personalOverrides).find((row) => row.effective_date === date)
    ?? computeEffectiveWeek(studioDefaults, personalDefaults)[dayOfWeek];
}

function windowConfigured(
  date: string,
  dayOfWeek: number,
  defaults: ReadonlyArray<ScopedDefault>,
  overrides: ReadonlyArray<ScopedOverride>,
  practitionerId: string | null,
): boolean {
  return defaults.some((row) => row.practitioner_id == null && row.day_of_week === dayOfWeek)
    || overrides.some((row) => row.practitioner_id == null && row.effective_date === date)
    || (practitionerId != null && (
      defaults.some((row) => row.practitioner_id === practitionerId && row.day_of_week === dayOfWeek)
      || overrides.some((row) => row.practitioner_id === practitionerId && row.effective_date === date)
    ));
}

export function resolvePractitionerDayAvailability(args: {
  date: string;
  dayOfWeek: number;
  defaults: ReadonlyArray<ScopedDefault>;
  overrides: ReadonlyArray<ScopedOverride>;
  practitionerId: string;
  capacityEnabled: boolean;
}): {
  availability: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
  closedDay: boolean;
} {
  const { date, dayOfWeek, defaults, overrides } = args;
  const scope = args.capacityEnabled ? args.practitionerId : null;
  const window = effectiveWindow(date, dayOfWeek, defaults, overrides, scope);
  const configured = windowConfigured(date, dayOfWeek, defaults, overrides, scope);
  return {
    availability: configured ? { isOpen: window.is_open, openTime: window.open_time, closeTime: window.close_time } : null,
    closedDay: !window.is_open,
  };
}

export function resolvePractitionerOwnHours(args: {
  date: string;
  dayOfWeek: number;
  defaults: ReadonlyArray<ScopedDefault>;
  overrides: ReadonlyArray<ScopedOverride>;
  practitionerId: string;
}): {
  window: { isOpen: boolean; openTime: string | null; closeTime: string | null } | null;
  source: "own" | "studio";
} {
  const { date, dayOfWeek, defaults, overrides, practitionerId } = args;
  const window = effectiveWindow(date, dayOfWeek, defaults, overrides, practitionerId);
  const configured = windowConfigured(date, dayOfWeek, defaults, overrides, practitionerId);
  const ownOverride = overrides.some((row) => row.practitioner_id === practitionerId && row.effective_date === date);
  const studioOverride = overrides.some((row) => row.practitioner_id == null && row.effective_date === date);
  const ownDefault = defaults.some((row) => row.practitioner_id === practitionerId && row.day_of_week === dayOfWeek);
  return {
    window: configured ? { isOpen: window.is_open, openTime: window.open_time, closeTime: window.close_time } : null,
    source: ownOverride || (!studioOverride && ownDefault) ? "own" : "studio",
  };
}
