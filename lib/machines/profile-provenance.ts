import { machineModelLabel } from "./display-name";
import type { EvidenceRef, MachineProfile } from "./profile-contract";

export type ProfileProvenance = {
  title: string;
  versionLabel: string;
  sources: string[];
  confirmation: "confirmed" | "pending" | "not-applicable";
  confirmationLabel: string;
};

const MANUFACTURER_KINDS: ReadonlySet<EvidenceRef["kind"]> = new Set([
  "manufacturer-manual",
  "manufacturer-authored-manual-mirror",
  "manufacturer-brochure",
  "manufacturer-product-page",
  "manufacturer-comparison-matrix",
]);

const KIND_LABEL: Record<EvidenceRef["kind"], string> = {
  "manufacturer-manual": "Manufacturer manual",
  "manufacturer-authored-manual-mirror": "Manufacturer manual (mirror)",
  "manufacturer-brochure": "Manufacturer brochure",
  "manufacturer-product-page": "Manufacturer product page",
  "manufacturer-comparison-matrix": "Manufacturer comparison chart",
  "designer-first-hand-account": "Designer account",
  "practitioner-report": "Practitioner report",
  "studio-device-photo": "Studio photo of the unit",
};

export function profileProvenance(profile: MachineProfile): ProfileProvenance {
  const sources = profile.evidence
    .filter((e) => MANUFACTURER_KINDS.has(e.kind))
    .map((e) =>
      [KIND_LABEL[e.kind], e.locator, `consulted ${e.consultedOn}`]
        // The locator may carry a document hash for audit; the reader gets the
        // human part (edition and pages), not the digest.
        .filter((part): part is string => Boolean(part))
        .map((part) => part.replace(/;?\s*SHA256 [0-9a-f]{64}/i, ""))
        .join(", "),
    );
  const confirmed = profile.verification === "device-confirmed";
  const documented = profile.verification === "manufacturer-documented";
  return {
    title: machineModelLabel(profile),
    versionLabel: `Profile version ${profile.version}`,
    sources,
    confirmation: confirmed ? "confirmed" : documented ? "pending" : "not-applicable",
    confirmationLabel: confirmed
      ? "Confirmed against this studio's unit"
      : documented
        ? "Pending studio confirmation"
        : "Not manufacturer-verified",
  };
}
