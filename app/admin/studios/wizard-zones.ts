import "server-only";
import { studioTimezoneChoices } from "@/lib/studios/studio-timezone";
import { timezoneLabel } from "@/lib/studios/timezone-labels";
import type { WizardZones } from "./offer-wizard";

const named = (country: keyof WizardZones) => studioTimezoneChoices(country).map((value) => ({ value, label: timezoneLabel(value) }));

export const wizardZones = (): WizardZones => ({ CA: named("CA"), US: named("US") });
