import "server-only";
import { studioTimezoneChoices } from "@/lib/studios/studio-timezone";
import { withoutHeldTimezones } from "@/lib/studios/zone-hold";
import { timezoneLabel } from "@/lib/studios/timezone-labels";
import type { WizardZones } from "./offer-wizard";

const named = (zones: string[]) => zones.map((value) => ({ value, label: timezoneLabel(value) }));

export const wizardZones = (): WizardZones => ({ CA: named(studioTimezoneChoices("CA")), US: named(studioTimezoneChoices("US")) });

export const newStudioZones = (): WizardZones => ({
  CA: named(withoutHeldTimezones(studioTimezoneChoices("CA"))),
  US: named(withoutHeldTimezones(studioTimezoneChoices("US"))),
});
