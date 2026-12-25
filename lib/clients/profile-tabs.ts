import type { ProfileTab } from "@/components/profile-tab";

export type { ProfileTab };

export type ProfileTabViewer = { isOwner: boolean; insurance?: boolean };

const TABS: ReadonlyArray<{ value: ProfileTab; label: string; ownerOnly?: true; insuranceOnly?: true }> = [
  { value: "overview", label: "Overview" },
  { value: "sessions", label: "Sessions" },
  { value: "photos", label: "Photos" },
  { value: "health", label: "Health & Forms" },
  { value: "messages", label: "Messages" },
  { value: "notes", label: "Notes" },
  { value: "insurance", label: "Insurance", insuranceOnly: true },
  { value: "billing", label: "Billing", ownerOnly: true },
];

export function profileTabsFor(viewer: ProfileTabViewer): ReadonlyArray<{ value: ProfileTab; label: string }> {
  return TABS.filter((t) => (!t.ownerOnly || viewer.isOwner) && (!t.insuranceOnly || viewer.insurance === true)).map(({ value, label }) => ({ value, label }));
}

const LEGACY: Readonly<Record<string, { tab: ProfileTab }>> = {
  consultation: { tab: "notes" },
  personal: { tab: "notes" },
  treatment: { tab: "notes" },
};

export type ResolvedProfileTab = {
  tab: ProfileTab;
  denied: boolean;
};

export function resolveProfileTab(raw: string | null | undefined, viewer: ProfileTabViewer): ResolvedProfileTab {
  const value = (raw ?? "").trim().toLowerCase();
  if (Object.hasOwn(LEGACY, value)) return { ...LEGACY[value], denied: false };
  const found = TABS.find((t) => t.value === value);
  if (!found) return { tab: "overview", denied: false };
  if (found.ownerOnly && !viewer.isOwner) return { tab: "overview", denied: true };
  if (found.insuranceOnly && !viewer.insurance) return { tab: "overview", denied: true };
  return { tab: found.value, denied: false };
}

export function isLegacyProfileTab(raw: string | null | undefined): boolean {
  return Object.hasOwn(LEGACY, (raw ?? "").trim().toLowerCase());
}

export function canViewClientBilling(role: string | null | undefined): boolean {
  return role === "owner";
}
