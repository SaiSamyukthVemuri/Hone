import { PULSE_COUNT_DEFAULT, PULSE_DELAY_DEFAULT } from "@/lib/constants";
import type { BlockArea } from "@/lib/sessions/block-areas";

export type BlockSetupDraft = {
  mode: string;
  apilusModality: string;
  energyLevel: string;
  probeKey: string;
  probeLotNumber: string;
  machineFrequency: string;
  minutes: string;
  primaryArea: string;
  side: string;
  customAreaDetail: string;
  areas: BlockArea[];
  thermolysisIntensityPercent: string;
  thermolysisDurationSeconds: string;
  galvanicMa: string;
  galvanicDurationSeconds: string;
  unitsOfLye: string;
  pulseCount: string;
  pulseDelay: string;
  hairsTreated: string;
  comments: string;
  observationChips: string[];
  toleranceRating: string;
  reactionType: string;
  reactionNotes: string;
  cautionForNextSession: boolean;
  cautionNote: string;
  numbingStatus: string;
  numbingNotes: string;
  probeLotConfirmed: boolean;
  probeInventoryItemId: string | null;
};

export const EMPTY_BLOCK_SETUP_DRAFT: BlockSetupDraft = {
  mode: "",
  apilusModality: "",
  energyLevel: "",
  probeKey: "",
  probeLotNumber: "",
  machineFrequency: "",
  minutes: "",
  primaryArea: "",
  side: "",
  customAreaDetail: "",
  areas: [],
  thermolysisIntensityPercent: "",
  thermolysisDurationSeconds: "",
  galvanicMa: "",
  galvanicDurationSeconds: "",
  unitsOfLye: "",
  pulseCount: String(PULSE_COUNT_DEFAULT),
  pulseDelay: String(PULSE_DELAY_DEFAULT),
  hairsTreated: "",
  comments: "",
  observationChips: [],
  toleranceRating: "",
  reactionType: "",
  reactionNotes: "",
  cautionForNextSession: false,
  cautionNote: "",
  numbingStatus: "",
  numbingNotes: "",
  probeLotConfirmed: false,
  probeInventoryItemId: null,
};
