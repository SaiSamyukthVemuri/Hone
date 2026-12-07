import {
  findMode,
  modeFields,
  type MachineField,
  type MachineProfile,
  type NumericRange,
  type ObservationSource,
  type ReadingValue,
} from "./profile-contract";
import { profileById, profileAtVersion, MACHINE_CATALOGUE } from "./catalogue";

export type ReadingInput = {
  profileId: string;
  version: number;
  modeKey: string;
  stageKey?: string | null;
  fieldKey: string;
  value: ReadingValue;
  source: ObservationSource;
  channel?: number | null;
};

export type RefusalCode =
  | "unknown_profile"
  | "profile_not_offered"
  | "unknown_mode"
  // A mode the catalogue is not ready to record against, as distinct from a
  // mode the model does not have (Codex, #855 4304921312).
  | "mode_not_offered"
  | "unknown_field"
  | "stale_profile_version"
  // The version exists but has been SUPERSEDED, and this is new capture
  // (Codex, #855 4305019839). Distinct from `stale_profile_version`, which
  // means the catalogue carries no such version at all.
  | "superseded_profile_version"
  | "mode_requires_installed_option"
  | "malformed_value"
  // The contract declares the association mandatory and none was given
  // (Codex, #855 4304921322). Distinct from an out-of-range channel.
  | "channel_required"
  | "channel_not_supported"
  | "channel_out_of_range"
  | "outside_hardware_limit"
  /**
   * MORE DECIMAL PLACES THAN THE CONTRACT DOCUMENTS — a REFUSAL since #860
   * 4289974660, and it was a note until then.
   *
   * The note said "Stored exactly as entered", and that was a promise this
   * system could not keep: 0223's recording command refuses the same value
   * (`scale(v_value) > v_decimals`), so an advisory precision could never
   * reach a row. App and database disagreed, and the app's half was the one
   * making a claim to the practitioner.
   *
   * REFUSING IS THE SIDE THAT SURVIVES SCRUTINY, and the reason is one layer
   * further on than the disagreement. A reading row carries `value_numeric`
   * AND `decimals`, where decimals is the CONTRACT's, never the caller's
   * (`validate-submitted-readings` derives it). Persisting 1.234 against a
   * 2-decimal contract would store a row that disagrees with itself, and any
   * renderer formatting by `decimals` then shows 1.23 — the silent rewrite
   * both sides were written to prevent, reappearing at render time instead of
   * at save. So relaxing the database would not have preserved her reading; it
   * would have hidden a digit later and more quietly.
   *
   * IF THE DOCUMENTED PRECISION IS WRONG, the remedy is the catalogue's own:
   * `unverified: ["decimals"]` exists precisely because an inferred precision
   * is a known hazard, and the fix is an evidence review that republishes the
   * contract — not a row the record cannot render faithfully.
   */
  | "precision_beyond_contract";

export type NoteCode =
  | "channel_beyond_unverified_count"
  | "outside_published_specification"
  | "recommended_protocol_only"
  | "documentation_discrepancy"
  | "provenance_mismatch"
  | "absence_reason_contradicts_contract"
  | "field_evidence_pending";

export type ValidationNote = { code: NoteCode; message: string };

export type ValidationOutcome =
  | {
      ok: true;
      recorded: ReadingValue;
      field: MachineField;
      notes: ValidationNote[];
    }
  | { ok: false; code: RefusalCode; message: string };

export type ValidateOptions = {
  installedOptions?: readonly string[];
  allowNonOffered?: boolean;
  catalogue?: readonly MachineProfile[];
};

const NON_NEGATIVE = new Set([
  "duration",
  "current",
  "count",
  "percentage",
  "frequency",
  "intensity",
  "energy-display",
]);

function decimalsOf(n: number): number {
  if (Number.isInteger(n)) return 0;
  const s = String(n);
  if (s.includes("e") || s.includes("E")) return Infinity;
  return (s.split(".")[1] ?? "").length;
}

function rangeNote(r: NumericRange, value: number): ValidationNote | null {
  const below = r.min !== undefined && value < r.min;
  const above = r.max !== undefined && value > r.max;
  if (!below && !above) return null;

  const bound = below ? `minimum ${r.min}` : `maximum ${r.max}`;
  if (r.discrepancy) {
    return {
      code: "documentation_discrepancy",
      message: `${value} falls outside the documented ${bound}, and the sources disagree about that bound (${r.discrepancy}). The value is recorded as observed; the disagreement is the finding.`,
    };
  }
  if (r.class === "recommended-protocol") {
    return {
      code: "recommended_protocol_only",
      message: `${value} falls outside a recommended protocol ${bound} (${r.evidence}). Guidance only — recorded as observed.`,
    };
  }
  return {
    code: "outside_published_specification",
    message: `${value} falls outside the published ${bound} (${r.evidence}). Recorded as observed; printed specification wording is not a hardware limit.`,
  };
}

export function validateReading(
  input: ReadingInput,
  options: ValidateOptions = {},
): ValidationOutcome {
  const catalogue = options.catalogue ?? MACHINE_CATALOGUE;
  const profile = profileAtVersion(input.profileId, input.version, catalogue);

  if (!profile) {
    const anyVersion = profileById(input.profileId, catalogue);
    if (!anyVersion) {
      return {
        ok: false,
        code: "unknown_profile",
        message: `No catalogue profile '${input.profileId}'. An unsupported device is never offered as a verified named profile.`,
      };
    }
    return {
      ok: false,
      code: "stale_profile_version",
      message: `Reading was captured against contract version ${input.version}; the catalogue carries ${anyVersion.profileId} at version ${anyVersion.version} and no contract for version ${input.version}. A historical reading can only render against the version it was captured under, so that version must stay in the catalogue.`,
    };
  }

  if (!options.allowNonOffered) {
    const current = profileById(input.profileId, catalogue);
    if (current && current.version !== profile.version) {
      return {
        ok: false,
        code: "superseded_profile_version",
        message: `'${profile.profileId}' contract version ${input.version} has been superseded by version ${current.version}. A new reading records against the current contract — reload before recording. The existing version ${input.version} readings keep rendering against version ${input.version}.`,
      };
    }
  }

  if (!options.allowNonOffered && profile.availability !== "active") {
    return {
      ok: false,
      code: "profile_not_offered",
      message: `Profile '${profile.profileId}' is ${profile.availability}: ${
        profile.availabilityReason ?? "not offered for new capture"
      }`,
    };
  }

  const mode = findMode(profile, input.modeKey);
  if (!mode) {
    return {
      ok: false,
      code: "unknown_mode",
      message: `Profile '${profile.profileId}' has no mode '${input.modeKey}'. Modes are per exact model and are never inherited from the family.`,
    };
  }

  if (!options.allowNonOffered && (mode.availability !== "active" || mode.captureHold)) {
    return {
      ok: false,
      code: "mode_not_offered",
      message: mode.captureHold ?? `Mode '${mode.key}' of '${profile.profileId}' is ${mode.availability} and is not offered for new capture.`,
    };
  }

  if (!options.allowNonOffered && mode.requiresInstalledOption) {
    const installed = options.installedOptions ?? [];
    if (!installed.includes(mode.requiresInstalledOption)) {
      return {
        ok: false,
        code: "mode_requires_installed_option",
        message: `Mode '${mode.key}' needs the '${mode.requiresInstalledOption}' option, which this device does not report as installed.`,
      };
    }
  }

  const wantStage = input.stageKey ?? null;
  const entry = modeFields(mode).find(
    ({ field, stageKey }) => field.key === input.fieldKey && stageKey === wantStage,
  );
  if (!entry) {
    return {
      ok: false,
      code: "unknown_field",
      message: `Mode '${mode.key}' of '${profile.profileId}' has no field '${input.fieldKey}'${
        wantStage ? ` in stage '${wantStage}'` : " at mode level"
      }.`,
    };
  }
  const field = entry.field;

  if (
    input.channel == null &&
    profile.channels?.associationRequired === true &&
    input.value.kind !== "absent"
  ) {
    return {
      ok: false,
      code: "channel_required",
      message: `'${profile.profileId}' has independently controlled channels and requires each reading to name one.`,
    };
  }

  if (input.channel != null) {
    if (!profile.channels) {
      return {
        ok: false,
        code: "channel_not_supported",
        message: `'${profile.profileId}' has no independently controlled channels. A probe-holder outlet is not a channel.`,
      };
    }
    if (!Number.isInteger(input.channel) || input.channel < 1) {
      return {
        ok: false,
        code: "channel_out_of_range",
        message: `Channel ${input.channel} is not a possible channel number.`,
      };
    }
    const countQualifies =
      profile.channels.verification === "manufacturer-documented" ||
      profile.channels.verification === "device-confirmed";
    if (input.channel > profile.channels.count && countQualifies) {
      return {
        ok: false,
        code: "channel_out_of_range",
        message: `Channel ${input.channel} is outside 1..${profile.channels.count}.`,
      };
    }
  }

  const notes: ValidationNote[] = [];

  if (
    input.channel != null &&
    profile.channels &&
    input.channel > profile.channels.count
  ) {
    notes.push({
      code: "channel_beyond_unverified_count",
      message: `Channel ${input.channel} is above the ${profile.channels.count} this profile records, and that count is ${profile.channels.verification} — no source establishes it. Recorded as observed; the channel count is the finding.`,
    });
  }

  if (
    field.verification === "unverified" ||
    field.verification === "pending-evidence"
  ) {
    notes.push({
      code: "field_evidence_pending",
      message: `Field '${field.key}' is ${field.verification}: ${
        field.note ?? "its label, unit or precision is not yet confirmed against this exact model"
      }`,
    });
  }

  if (field.expectedSource !== input.source) {
    notes.push({
      code: "provenance_mismatch",
      message: `Field '${field.key}' is normally ${field.expectedSource}${
        field.editable ? "" : " and is not editable on the machine"
      }, but this reading is marked ${input.source}.`,
    });
  }

  if (input.value.kind === "absent") {
    if (input.value.reason === "not-applicable") {
      notes.push({
        code: "absence_reason_contradicts_contract",
        message: `Field '${field.key}' is part of mode '${mode.key}', so 'not-applicable' contradicts the contract. Recorded as given; 'not-recorded' is likely meant.`,
      });
    }
    return { ok: true, recorded: input.value, field, notes };
  }

  const kind = field.valueKind ?? "number";
  if (input.value.kind === "text") {
    if (kind === "number" || typeof input.value.value !== "string" ||
        !input.value.value.trim() || [...input.value.value].length > 500 || input.value.value.includes("\0") ||
        (kind === "choice" && !field.choices?.includes(input.value.value))) {
      return { ok: false, code: "malformed_value", message: `Field '${field.key}' needs its documented text or choice, exactly as recorded.` };
    }
    return { ok: true, recorded: input.value, field, notes };
  }
  if (kind !== "number") return { ok: false, code: "malformed_value", message: `Field '${field.key}' needs text, not a number.` };

  const value = input.value.value;

  if (!Number.isFinite(value)) {
    return {
      ok: false,
      code: "malformed_value",
      message: `Field '${field.key}' received a non-finite number.`,
    };
  }
  if (value < 0 && NON_NEGATIVE.has(field.quantity)) {
    return {
      ok: false,
      code: "malformed_value",
      message: `Field '${field.key}' is a ${field.quantity}; ${value} is not a possible observation. This is malformed input, not a documented bound.`,
    };
  }

  for (const r of field.ranges ?? []) {
    if (r.class !== "hardware-enforced" || r.discrepancy) continue;
    const below = r.min !== undefined && value < r.min;
    const above = r.max !== undefined && value > r.max;
    if (below || above) {
      return {
        ok: false,
        code: "outside_hardware_limit",
        message: `Field '${field.key}': the machine cannot be set to ${value} (hardware limit ${
          below ? `min ${r.min}` : `max ${r.max}`
        }, evidence ${r.evidence}).`,
      };
    }

    if (r.step !== undefined && r.step > 0 && r.min !== undefined) {
      const base = r.min;
      const steps = (value - base) / r.step;
      const drift = Math.abs(steps - Math.round(steps));
      if (drift > 1e-9 * Math.max(1, Math.abs(steps))) {
        return {
          ok: false,
          code: "outside_hardware_limit",
          message: `Field '${field.key}': the machine moves in steps of ${r.step} from ${base}, so it cannot be set to ${value} (evidence ${r.evidence}).`,
        };
      }
    }
  }

  for (const r of field.ranges ?? []) {
    if (r.class === "hardware-enforced" && !r.discrepancy) continue;
    const n = rangeNote(r, value);
    if (n) notes.push(n);
  }

  const given = decimalsOf(value);
  const decimalsEstablished = !(field.unverified ?? []).includes("decimals");
  if (decimalsEstablished && given > field.decimals) {
    return {
      ok: false,
      code: "precision_beyond_contract",
      message: `Field '${field.key}' is documented to ${field.decimals} decimal place(s); ${value} carries ${
        given === Infinity ? "exponential" : given
      }. Enter it as the machine displays it — this is not rounded for you, because a precision the record cannot render faithfully is not the reading you took.`,
    };
  }

  return { ok: true, recorded: input.value, field, notes };
}

export function carryForwardCompatibility(
  from: { profileId: string; version: number; modeKey: string },
  to: { profileId: string; version: number; modeKey: string },
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
):
  | { carry: true }
  | { carry: false; reason: "profile" | "version" | "mode" | "unknown"; message: string } {
  if (from.profileId !== to.profileId) {
    return {
      carry: false,
      reason: "profile",
      message:
        "A different machine. Readings do not transfer between models, and a preset is not interchangeable across them.",
    };
  }
  const profile = profileById(to.profileId, catalogue);
  if (!profile) {
    return { carry: false, reason: "unknown", message: "Unknown target profile." };
  }
  if (from.version !== to.version) {
    return {
      carry: false,
      reason: "version",
      message:
        "The field contract changed between these versions, so labels, units or precision may differ. The prior values stay on their own version untouched.",
    };
  }
  if (from.modeKey !== to.modeKey) {
    return {
      carry: false,
      reason: "mode",
      message:
        "A different mode exposes different fields; carrying the previous mode's readings over would misattribute them.",
    };
  }

  if (to.version !== profile.version) {
    return {
      carry: false,
      reason: "version",
      message:
        "The target is not the current field contract for this model, so carrying values into it would attribute them to a contract that is not in use.",
    };
  }
  if (!findMode(profile, to.modeKey)) {
    return {
      carry: false,
      reason: "mode",
      message:
        "The target mode does not exist on this model. Modes are per exact model and are never inherited from the family.",
    };
  }

  return { carry: true };
}
