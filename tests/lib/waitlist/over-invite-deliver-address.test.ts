import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({
  studio: { id: "s", name: "S", postcare_contact_email: null, owner_email: null } as unknown,
  deliveries: [] as { recipientEmail: string; recipientName?: string | null; expiresAt: Date; studio: { timezone?: string | null } }[],
  deliverState: "accepted" as string,
  readerCalls: [] as string[],
  retryDeliver: [] as unknown[],
  absentColumns: [] as string[],
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const q: Record<string, unknown> = {};
    let columns: string[] = [];
    for (const k of ["from", "eq"]) q[k] = () => q;
    q.select = (cols: string) => { columns = cols.split(","); return q; };
    q.maybeSingle = async () => {
      const absent = columns.find((c) => h.absentColumns.includes(c));
      if (absent) return { data: null, error: { code: "42703", message: `column studios.${absent} does not exist` } };
      return { data: h.studio && Object.fromEntries(Object.entries(h.studio as object).filter(([k]) => columns.includes(k))), error: null };
    };
    return q;
  },
}));
vi.mock("@/lib/waitlist/invite-to-book-adapter", () => ({
  deliverInvitation: async (a: { recipientEmail: string; recipientName?: string | null; expiresAt: Date; studio: { timezone?: string | null } }) => {
    h.deliveries.push(a);
    return { state: h.deliverState };
  },
  recordObservedDelivery: async () => {},
}));
const { invitationExpiryLabel } = await import("@/lib/waitlist/invitation-deadline");
const { deliverIssued } = await import("@/lib/waitlist/over-invite-deliver");
const issued = (deliveryEmail: string | null, deliveryName: string | null = null) => ({ invitationId: "inv", rawToken: "tok", issuedAt: new Date("2026-01-01T00:00:00Z"), expiresAt: new Date("2026-01-02T00:00:00Z"), deliveryEmail, deliveryName });
const reader = (answer: { data: unknown; error: unknown }) => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq"]) q[k] = () => q;
  q.maybeSingle = async () => answer;
  return { from: (t: string) => { h.readerCalls.push(t); return q; } } as never;
};
beforeEach(() => { h.absentColumns = []; h.deliveries = []; h.readerCalls = []; h.deliverState = "accepted"; h.studio = { id: "s", name: "S", postcare_contact_email: null, owner_email: null }; });
describe("deliverIssued: where the recipient address comes from", () => {
  it("uses the address the admit command returned, and reads nothing else", async () => {
    expect(await deliverIssued("s", issued("a@b.co"), "e", reader({ data: { email: "other@b.co" }, error: null }))).toBe("accepted");
    expect(h.deliveries.map((d) => d.recipientEmail)).toEqual(["a@b.co"]);
    expect(h.readerCalls).toEqual([]);
  });
  it("passes the studio's time zone, so an evening deadline names the studio's own day", async () => {
    h.studio = { id: "s", name: "S", timezone: "America/Toronto", postcare_contact_email: null, owner_email: null };
    await deliverIssued("s", { ...issued("a@b.co"), expiresAt: new Date("2027-01-10T02:00:00Z") }, "e");
    const [sent] = h.deliveries;
    expect(invitationExpiryLabel(sent!.expiresAt, sent!.studio.timezone ?? null)).toContain("Saturday, January 9, 2027 at 9:00 PM");
  });
  it("with no returned address (a retry), falls back to the owner's own session reader", async () => {
    expect(await deliverIssued("s", issued(null), "e", reader({ data: { email: "stored@b.co" }, error: null }))).toBe("accepted");
    expect(h.readerCalls).toEqual(["new_client_waitlist_entries"]);
    expect(h.deliveries.map((d) => d.recipientEmail)).toEqual(["stored@b.co"]);
  });
  it("with no reader and no address, it is refused and the provider is never called", async () => {
    expect(await deliverIssued("s", issued(null), "e")).toBe("refused");
    expect(h.deliveries).toEqual([]);
  });
  it("a reader that fails, finds nothing, or finds an empty address is refused with no provider call", async () => {
    for (const answer of [{ data: null, error: { message: "x" } }, { data: null, error: null }, { data: { email: "" }, error: null }, { data: { email: 5 }, error: null }]) {
      expect(await deliverIssued("s", issued(null), "e", reader(answer))).toBe("refused");
    }
    expect(h.deliveries).toEqual([]);
  });
  it("a studio that cannot be read is unknown, with no provider call", async () => {
    h.studio = null;
    expect(await deliverIssued("s", issued("a@b.co"), "e")).toBe("unknown");
    expect(h.deliveries).toEqual([]);
  });
});
describe("deliverIssued: the waitlist entry's name reaches the invitation email", () => {
  it("passes the name the admit command returned", async () => {
    expect(await deliverIssued("s", issued("a@b.co", "Jordan Sample"), "e")).toBe("accepted");
    expect(h.deliveries[0]!.recipientName).toBe("Jordan Sample");
  });
  it("on a retry, reads the name with the stored address in one read", async () => {
    expect(await deliverIssued("s", issued(null), "e", reader({ data: { email: "stored@b.co", name: "Jordan Sample" }, error: null }))).toBe("accepted");
    expect(h.readerCalls).toEqual(["new_client_waitlist_entries"]);
    expect(h.deliveries[0]!.recipientName).toBe("Jordan Sample");
  });
});
describe("deliverIssued: the studio's location reaches the invitation email", () => {
  it("reads the address and who may see it, and hands both to the email", async () => {
    h.studio = { id: "s", name: "S", postcare_contact_email: null, owner_email: null, address: "12 Sample Lane", address_visibility: "both" };
    expect(await deliverIssued("s", issued("a@b.co"), "e")).toBe("accepted");
    expect(h.deliveries[0]!.studio).toMatchObject({ address: "12 Sample Lane", address_visibility: "both" });
  });
});
describe("deliverIssued: a database without the address visibility setting", () => {
  it("still delivers, with the address", async () => {
    h.absentColumns = ["address_visibility"];
    h.studio = { id: "s", name: "S", postcare_contact_email: null, owner_email: null, address: "12 Sample Lane" };
    expect(await deliverIssued("s", issued("a@b.co"), "e")).toBe("accepted");
    expect(h.deliveries[0]!.studio).toMatchObject({ address: "12 Sample Lane" });
  });
});

