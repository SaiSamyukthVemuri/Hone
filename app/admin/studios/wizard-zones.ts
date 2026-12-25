import "server-only";
import { studioTimezoneChoices } from "@/lib/studios/studio-timezone";
import { timezoneOptions } from "@/lib/studios/timezone-labels";
import type { WizardZones } from "./offer-steps";

export const wizardZones = (): WizardZones => ({ all: timezoneOptions(studioTimezoneChoices(null)), CA: studioTimezoneChoices("CA"), US: studioTimezoneChoices("US") });
