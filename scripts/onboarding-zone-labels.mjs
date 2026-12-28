import { writeFileSync } from "node:fs";
import { timezoneOptions } from "../lib/studios/timezone-labels.ts";

const zones = [...Intl.supportedValuesOf("timeZone"), "UTC"].sort();
const labels = Object.fromEntries(timezoneOptions(zones).map(({ value, label }) => [value, label]));
writeFileSync(new URL("../lib/onboarding/zone-labels.json", import.meta.url), JSON.stringify(labels, null, 2) + "\n");
