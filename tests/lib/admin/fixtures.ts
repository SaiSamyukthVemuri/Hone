import type { StudioRecord } from "@/lib/admin/studios";
import type { StudioSubscription } from "@/lib/admin/console-reads";

export const NOW = Date.parse("2026-12-24T12:00:00Z");
export const inDays = (n: number) => new Date(NOW + n * 86_400_000).toISOString();

export const subscription = (over: Partial<StudioSubscription> = {}): StudioSubscription => ({
  studioId: "s1", plan: "solo", status: "active", pending: null, cancelAt: null, canceledAt: null, unpaidSince: null, unpaidInvoice: null,
  writtenOff: false, decides: true, customer: "cus_1", subscription: "sub_1", ...over,
});

export const record = (over: Partial<StudioRecord> = {}): StudioRecord => ({
  id: "s1", name: "Example studio", slug: "example", ownerName: "Example owner", ownerEmail: "owner@example.test", createdAt: inDays(-100),
  joined: true, invite: "accepted", invitedUntil: null, invitationEndedAt: null, missing: [],
  kind: { key: "none", label: "Existing studio, no subscription", tone: "neutral", detail: null },
  plan: null, country: "CA", region: "ON", subscription: null, lifecycle: { key: "active", stopsAt: null }, lastActivityAt: inDays(-1), ...over,
});
