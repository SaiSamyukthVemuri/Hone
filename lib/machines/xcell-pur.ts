import { sliceViolations } from "./slice-gate";
import type { EvidenceRef, MachineField, MachineMode, MachineProfile, ModeStage, OpenQuestion } from "./profile-contract";

export const XCELL_PUR_PROFILE_ID = "dectro-apilus:xcell-pur";

const PAGE: EvidenceRef = {
  id: "xcell-pur-dectro-product-page",
  kind: "manufacturer-product-page",
  url: "https://www.dectro.com/en/apilus-xcell-pur-01-0600",
  locator: "Apilus xCell Pur, product code 01-0600; technical specifications and the MultiPlex description",
  consultedOn: "2026-11-18",
  establishes:
    "That the model is named xCell Pur; it has a colour touch screen; its thermolysis functions are PicoFlash, MeloFlash, MultiPlex and (optional) Synchro; it displays U.L. and E.L.; MultiPlex is slow thermolysis followed by an ultrarapid PicoFlash pulse.",
  doesNotEstablish:
    "Any field label, native unit, display precision, bound, software version or manual edition, or which RF frequency the MultiPlex pulse uses.",
};

const PHOTO: EvidenceRef = {
  id: "xcell-pur-multiplex-screen-photo",
  kind: "studio-device-photo",
  locator:
    "Photo of the practitioner's own unit's MultiPlex screen, taken 2026-11-16 (the screen's own clock), readings confirmed by the practitioner 2026-11-18",
  consultedOn: "2026-11-18",
  establishes:
    "On that one unit, at those values: slow thermolysis 1.82 s and 11 %; flash thermolysis 0.043 s, 76 % and 2 pulses; an interval of 0.50 s between flash pulses; a displayed EL of 717; a UL shown as '--'; the unit of every field and the number of decimals displayed.",
  doesNotEstablish:
    "The software or firmware version, the manual edition, any bound, whether the number of displayed decimals is fixed or varies with the value, whether the interval is shown when the pulse count is 1, or what the counter, timer, probe/area/program indicators or the 'Enabled' indicator mean.",
};

const CHART: EvidenceRef = {
  id: "xcell-pur-dectro-cross-reference-chart-en26",
  kind: "manufacturer-comparison-matrix",
  url: "https://www.dectro.com/img/product/description/tableau-comparatif_11x17_en26.pdf",
  locator:
    "Dectro 'Cross Reference Chart' (Apilus), 11x17 PDF, edition en26, xCell Pur column: Frequency block, the thermolysis rows and 'Key to calculate U.L.' / 'Key to calculate eL'",
  consultedOn: "2026-11-18",
  establishes:
    "For the xCell Pur column: 27.12 MHz is ticked and 13.56 MHz is not; PicoFlash and MeloFlash (defined as 27.12 MHz) are ticked and MicroFlash, Flash and Thermolysis (13.56 MHz) are not; MultiPlex (slow thermolysis plus a MicroFlash or PicoFlash pulse) is ticked, so on this model its pulse is PicoFlash; U.L. and eL are keys the unit calculates.",
  doesNotEstablish:
    "A sentence stating the MultiPlex frequency, a separate frequency for the slow-thermolysis component, any field label, unit, precision or bound, or the software version. It is a chart, not the user manual.",
};

function field(
  key: string,
  nativeLabel: string,
  quantity: MachineField["quantity"],
  unit: MachineField["unit"],
  decimals: number,
  extra: Partial<MachineField> = {},
): MachineField {
  return {
    key, nativeLabel, quantity, unit, decimals,
    optional: false,
    expectedSource: "practitioner-entered",
    editable: true,
    verification: "device-confirmed",
    evidence: [PHOTO.id],
    ...extra,
  };
}

const slow: ModeStage = {
  key: "slow_thermolysis",
  nativeLabel: "Slow thermolysis",
  note: "The warming component. Shown as the blue panel with a waveform symbol; the text label is the practitioner's wording, not on-screen text. Must stay separate from the flash component.",
  fields: [
    field("slow_thermolysis_duration", "Duration", "duration", "s", 2),
    field("slow_thermolysis_intensity", "Intensity", "intensity", "%", 0),
  ],
};

const flash: ModeStage = {
  key: "snap",
  nativeLabel: "Flash thermolysis",
  note: "The pulse component. Shown as the green panel with a lightning symbol; the text label is the practitioner's wording, not on-screen text. The manufacturer's page calls this pulse PicoFlash, but the screen as photographed does not, so no PicoFlash wording and no frequency is asserted here.",
  fields: [
    field("snap_duration", "Duration", "duration", "s", 3),
    field("snap_intensity", "Intensity", "intensity", "%", 0),
    field("snap_count", "Pulse count", "count", "count", 0, {
      note: "The screen shows a pulse-train symbol and '2 X' with no text label.",
    }),
    field("snap_interval", "Interval between flash pulses", "duration", "s", 2, {
      optional: true,
      note: "Shown in the screen header with a clock-pulse symbol. Optional: it is not established that it appears when the pulse count is 1 (the existing charting records a delay between pulses only when there are several).",
    }),
  ],
};

const multiplex: MachineMode = {
  key: "multiplex",
  nativeLabel: "MultiPlex",
  family: "thermolysis",
  fields: [
    field("displayed_el", "EL", "energy-display", "device-display", 0, {
      optional: true,
      expectedSource: "machine-displayed",
      editable: false,
      evidence: [PHOTO.id, PAGE.id, CHART.id],
      note: "The machine's own displayed energy level, recorded exactly as shown. Hone never calculates, checks, defaults or converts it, and it is not the ST 350's UL or the 5HD's UE. Dectro's chart lists eL as a value the unit calculates.",
    }),
    field("displayed_ul", "UL", "energy-display", "none", 0, {
      optional: true,
      valueKind: "text",
      expectedSource: "machine-displayed",
      editable: false,
      evidence: [PHOTO.id, PAGE.id, CHART.id],
      note: "Recorded as text exactly as displayed: it shows '--' on the photographed screen and no populated UL has been seen, so no number format is assumed. A blank UL stores no reading: never 0, never a default. It is not the ST 350's UL or the 5HD's UE.",
    }),
  ],
  stages: [slow, flash],
  availability: "blocked",
  verification: "manufacturer-documented",
  evidence: [PAGE.id, PHOTO.id, CHART.id],
};

type RecordedLimit = Pick<OpenQuestion, "id" | "question" | "resolvedBy">;

const softwareVersion: RecordedLimit = {
  id: "xcell-pur-software-version",
  question:
    "Which software version does the practitioner's unit run, and which xCell Pur manual edition covers it? Neither is known: the contract is device-observed on one unit, version unknown.",
  resolvedBy: "A photo of the unit's version or about screen; the manual's cover and back page (part number, edition) and its MultiPlex pages.",
};

const frequency: RecordedLimit = {
  id: "xcell-pur-multiplex-frequency",
  question:
    "Dectro's Cross Reference Chart (en26) ticks 27.12 MHz and not 13.56 MHz for the xCell Pur, and its MultiPlex pulse is PicoFlash (27.12 MHz). It is a chart, not the manual: it prints no sentence stating the MultiPlex frequency and no separate frequency for the slow-thermolysis component.",
  resolvedBy: "The matching manual edition, or a screen that shows the frequency.",
};

const precision: RecordedLimit = {
  id: "xcell-pur-multiplex-display-precision",
  question:
    "The maximum decimals (2 on the slow duration and the interval, 3 on the flash duration, 0 elsewhere) rest on one screen. Does the unit always display that many places, and is the pulse count or interval shown at a count of 1? A finer reading is refused, never rounded.",
  resolvedBy:
    "A second MultiPlex screen photo with different values (for example 1.80 s, 0.040 s, 0.50 s and a pulse count of 1).",
};

const ulFormat: RecordedLimit = {
  id: "xcell-pur-ul-populated-format",
  question: "What does a populated UL look like? Only the blank '--' has been seen, so UL is stored as text exactly as displayed.",
  resolvedBy: "A MultiPlex screen where UL shows a value.",
};

export const XCELL_PUR_RECORDED_LIMITS: readonly RecordedLimit[] = [softwareVersion, frequency, precision, ulFormat];

function xcellPur(): MachineProfile {
  return {
    profileId: XCELL_PUR_PROFILE_ID,
    version: 1,
    family: "Dectro/Apilus",
    manufacturer: "Dectro",
    model: "xCell Pur",
    availability: "blocked",
    availabilityReason:
      "MultiPlex-only contract, device-observed on one unit (software version unknown), with the frequency from the manufacturer's published chart. Not a manual-documented contract.",
    verification: "manufacturer-documented",
    frequency: { kind: "fixed", mhz: 27.12, verification: "manufacturer-documented", evidence: [CHART.id, PAGE.id] },
    modes: [multiplex],
    evidence: [PAGE, PHOTO, CHART],
    openQuestions: [],
  };
}

export const XCELL_PUR_ACTIVE_MODES: readonly string[] = ["multiplex"];

export function applyXcellPurSlice(p: MachineProfile, allowed: readonly string[]): void {
  const allow = new Set(allowed);
  const refused = new Set(sliceViolations(p, { acceptDeviceConfirmed: true }).map((v) => v.modeKey));
  for (const m of p.modes) if (allow.has(m.key) && !refused.has(m.key)) m.availability = "active";
}

function enabled(): MachineProfile {
  const p = xcellPur();
  applyXcellPurSlice(p, XCELL_PUR_ACTIVE_MODES);
  if (p.modes.some((m) => m.availability === "active")) {
    p.availability = "active";
    p.availabilityReason = "MultiPlex enabled on device-observed evidence (the practitioner's own unit, software version unknown); the frequency is from Dectro's published chart. The slice gate passes the mode.";
  }
  return p;
}

export const XCELL_PUR_PROFILES: readonly MachineProfile[] = [enabled()];
