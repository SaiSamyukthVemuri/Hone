import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newBookingEmailRecipients } from "@/lib/booking/new-booking-recipients";

const owner = { id: "owner", display_name: "Synthetic owner", email: "owner@example.test" };
const ana = { id: "ana", display_name: "Synthetic one", email: "ana@example.test" };
const s = { owners: [] as unknown[], error: null as null | { code: string; message: string }, filters: [] as [string, unknown][] };
const from = vi.fn(() => {
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => { s.filters.push([k, v]); return q; },
    then: (done: (v: unknown) => unknown) => Promise.resolve({ data: s.error ? null : s.owners, error: s.error }).then(done),
  };
  return q;
});
const admin = { from } as unknown as SupabaseClient;
const recipients = (assigned: typeof ana | null, assignedByHone: boolean) =>
  newBookingEmailRecipients(admin, { studioId: "studio-1", assigned, assignedByHone }).then((r) => r.map((p) => p.id));

beforeEach(() => {
  s.owners = [owner];
  s.error = null;
  s.filters = [];
  from.mockClear();
});

describe("who is emailed about a new online booking", () => {
  it("nothing switched on, or a practitioner the client chose: only that practitioner, and no other read", async () => {
    expect(await recipients(owner, false)).toEqual(["owner"]);
    expect(await recipients(ana, false)).toEqual(["ana"]);
    expect(await recipients(null, false)).toEqual([]);
    expect(from).not.toHaveBeenCalled();
  });

  it("a visit Hone assigned: that practitioner and the studio's active owners", async () => {
    expect(await recipients(ana, true)).toEqual(["ana", "owner"]);
    expect(s.filters).toEqual([["studio_id", "studio-1"], ["role", "owner"], ["active", true]]);
  });

  it("nobody is emailed twice", async () => {
    expect(await recipients(owner, true)).toEqual(["owner"]);
    s.owners = [{ ...owner, email: " ANA@example.test " }];
    expect(await recipients(ana, true)).toEqual(["ana"]);
  });

  it("a failed owner read still emails the practitioner and logs no detail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    s.error = { code: "42501", message: "private detail" };
    expect(await recipients(ana, true)).toEqual(["ana"]);
    expect(log.mock.calls.flat().join(" ")).toContain("new_booking_owner_read_failed");
    expect(log.mock.calls.flat().join(" ")).not.toContain("private detail");
    log.mockRestore();
  });
});
