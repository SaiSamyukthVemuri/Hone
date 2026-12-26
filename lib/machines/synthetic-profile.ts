import "server-only";
import { isLoopbackUrl } from "@/lib/net/loopback";

import type { MachineProfile } from "./profile-contract";
import { MACHINE_CATALOGUE } from "./catalogue";
import { APILUS_3G_NATIVE_FIXTURES, APILUS_3G_TEXT_FIXTURES } from "./apilus-3g-fixtures";
import { XCELL_PRO_PROFILE_ID } from "./studio-machine-settings";

const SYNTHETIC_PROFILE_ID = "synthetic:demo-multineedle";

const FLAG = "HONE_SYNTHETIC_MACHINE_PROFILE";

export const SYNTHETIC_DEMO_PROFILE: MachineProfile = {
  profileId: SYNTHETIC_PROFILE_ID,
  version: 2,
  family: "Synthetic/Demo",
  manufacturer: "Synthetic",
  model: "Demo Multineedle",
  availability: "active",
  verification: "device-confirmed",
  availabilityReason: undefined,
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "synthetic-demo",
      kind: "studio-device-photo",
      consultedOn: "2026-10-12",
      establishes:
        "NOTHING about any real machine. This is a fabricated profile whose only purpose is to make the machine-first workflow demonstrable while every real model is still evidence-gated.",
      doesNotEstablish:
        "Any field, unit, precision, bound or capability of an Apilus, Silhouet-Tone or Permanence unit.",
    },
  ],
  openQuestions: [],
  channels: {
    count: 4,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: ["synthetic-demo"],
  },
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Galvanic",
      family: "galvanic",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["synthetic-demo"],
      stages: [],
      fields: [
        {
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "µA",
          decimals: 0,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-demo"],
        },
        {
          key: "duration",
          nativeLabel: "Time",
          quantity: "duration",
          unit: "s",
          decimals: 1,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-demo"],
        },
        {
          key: "energy_shown",
          nativeLabel: "Energy shown",
          quantity: "energy-display",
          unit: "device-display",
          decimals: 2,
          optional: true,
          expectedSource: "machine-displayed",
          editable: false,
          verification: "device-confirmed",
          evidence: ["synthetic-demo"],
        },
      ],
    },
  ],
};

export const SYNTHETIC_SINGLE_PROBE_PROFILE_ID = "synthetic:demo-single-probe";

const SYNTHETIC_SINGLE_PROBE: MachineProfile = {
  profileId: SYNTHETIC_SINGLE_PROBE_PROFILE_ID,
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Synthetic",
  model: "Demo Single-probe",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "synthetic-single",
      kind: "studio-device-photo",
      consultedOn: "2026-10-13",
      establishes:
        "A SYNTHETIC second model, carried only so machine switching and " +
        "per-model field contracts can be proved against two disagreeing " +
        "contracts. It corresponds to no real device.",
    },
  ],
  openQuestions: [],
  modes: [
    {
      key: "blend",
      nativeLabel: "Blend",
      family: "blend",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["synthetic-single"],
      stages: [],
      fields: [
        {
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "mA",
          decimals: 2,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-single"],
        },
        {
          key: "pulse_width",
          nativeLabel: "Pulse width",
          quantity: "duration",
          unit: "ms",
          decimals: 0,
          optional: true,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-single"],
        },
      ],
    },
    {
      key: "thermolysis",
      nativeLabel: "Thermolysis",
      family: "thermolysis",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["synthetic-single"],
      stages: [],
      fields: [
        {
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "µA",
          decimals: 1,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-single"],
        },
        {
          key: "intensity",
          nativeLabel: "Intensity",
          quantity: "intensity",
          unit: "%",
          decimals: 0,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["synthetic-single"],
        },
      ],
    },
  ],
};

const QA_XCELL_PRO: MachineProfile = {
  ...SYNTHETIC_SINGLE_PROBE,
  profileId: XCELL_PRO_PROFILE_ID,
  version: 1_000_001,
  model: "xCell Pro",
  variant: "QA fixture",
};

export function sandboxXcellProEnabled(studioId: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  return studioId !== null && studioId !== "" &&
    studioId === env.HONE_QA_XCELL_PRO_STUDIO_ID &&
    env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") === "https://ilchljxdcmizltvnjptz.supabase.co";
}

function deployedEnvironmentSignal(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

const HOSTED_SUPABASE_PATTERNS =
  /supabase\.co|supabase\.com|supabase\.in|pooler\.|amazonaws\.com|rds\.|azure|neon\.tech/i;

function talksToLocalSupabase(env: NodeJS.ProcessEnv): boolean {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return false;
  if (HOSTED_SUPABASE_PATTERNS.test(url)) return false;
  return isLoopbackUrl(url);
}

export function syntheticProfileEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (deployedEnvironmentSignal(env) !== null) return false;
  if (!talksToLocalSupabase(env)) return false;
  return env[FLAG] === "1";
}

export function catalogueForRuntime(
  env: NodeJS.ProcessEnv = process.env,
  studioId: string | null = null,
): readonly MachineProfile[] {
  if (sandboxXcellProEnabled(studioId, env)) return [...MACHINE_CATALOGUE, QA_XCELL_PRO];
  return syntheticProfileEnabled(env)
    ? [...MACHINE_CATALOGUE, SYNTHETIC_DEMO_PROFILE, SYNTHETIC_SINGLE_PROBE, ...APILUS_3G_NATIVE_FIXTURES, ...APILUS_3G_TEXT_FIXTURES]
    : MACHINE_CATALOGUE;
}

export function extraReuseProfiles(studioId: string, env: NodeJS.ProcessEnv = process.env) {
  const catalogue = catalogueForRuntime(env, studioId);
  if (catalogue === MACHINE_CATALOGUE) return undefined;
  return catalogue
    .filter((profile) => !MACHINE_CATALOGUE.includes(profile))
    .map(({ profileId, version, modes }) => ({ profileId, version, modes: modes.map(({ key }) => ({ key })) }));
}

export { SYNTHETIC_PROFILE_ID };
export { SYNTHETIC_SINGLE_PROBE };
