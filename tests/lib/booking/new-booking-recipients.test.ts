import { describe, expect, it } from "vitest";
import {
  loadActiveOwners,
  newBookingEmailRecipients,
  type StaffRecipient,
} from "@/lib/booking/new-booking-recipients";

// HON-146 (Sam, 5 Dec): "keep the owner notification and email without
// duplicating them when the owner is the assigned practitioner." A
// No-preference booking emails the practitioner it was assigned to AND every
// active owner, one email per person: deduplicated by user id (and, as a
// backstop, by address), the assigned practitioner first.

const person = (id: string, userId: string | null, email: string | null, name = id): StaffRecipient => ({
  id,
  user_id: userId,
  display_name: name,
  email,
});
const OWNER = person("owner", "u-owner", "owner@example.test");
const OWNER2 = person("owner2", "u-owner2", "owner2@example.test");
const P2 = person("p2", "u-p2", "p2@example.test");
const to = (rs: StaffRecipient[]) => rs.map((r) => r.email);

describe("newBookingEmailRecipients", () => {
  it("assigned a practitioner: the owner 1 + the practitioner 1", () => {
    expect(to(newBookingEmailRecipients(P2, [OWNER]))).toEqual(["p2@example.test", "owner@example.test"]);
  });

  it("assigned the owner: 1 in total", () => {
    expect(to(newBookingEmailRecipients(OWNER, [OWNER]))).toEqual(["owner@example.test"]);
  });

  it("two owners: 1 each, plus the practitioner", () => {
    expect(to(newBookingEmailRecipients(P2, [OWNER, OWNER2]))).toEqual([
      "p2@example.test",
      "owner@example.test",
      "owner2@example.test",
    ]);
  });

  it("one of two owners assigned: that owner once, the other owner once", () => {
    expect(to(newBookingEmailRecipients(OWNER2, [OWNER, OWNER2]))).toEqual(["owner2@example.test", "owner@example.test"]);
  });

  it("deduplicates by user id even when the rows differ", () => {
    const sameUser = person("owner-row-2", "u-p2", "p2-other@example.test");
    expect(to(newBookingEmailRecipients(P2, [sameUser]))).toEqual(["p2@example.test"]);
  });

  it("deduplicates by address as a backstop, case-insensitively", () => {
    const sameMailbox = person("owner", "u-owner", "P2@Example.test");
    expect(to(newBookingEmailRecipients(P2, [sameMailbox]))).toEqual(["p2@example.test"]);
  });

  it("nobody assigned: every owner still gets one", () => {
    expect(to(newBookingEmailRecipients(null, [OWNER, OWNER2]))).toEqual(["owner@example.test", "owner2@example.test"]);
  });

  it("someone with no address is skipped, never sent a blank recipient", () => {
    expect(to(newBookingEmailRecipients(person("p3", "u-p3", null), [OWNER]))).toEqual(["owner@example.test"]);
    expect(to(newBookingEmailRecipients(person("p4", "u-p4", "  "), [OWNER]))).toEqual(["owner@example.test"]);
  });
});

describe("loadActiveOwners", () => {
  function fakeAdmin(result: { data: unknown; error: unknown }) {
    const filters: Array<[string, unknown]> = [];
    let selected = "";
    let table = "";
    const chain = {
      select(cols: string) {
        selected = cols;
        return chain;
      },
      eq(col: string, val: unknown) {
        filters.push([col, val]);
        return chain;
      },
      then(resolve: (v: unknown) => unknown) {
        return Promise.resolve(result).then(resolve);
      },
    };
    return {
      get table() {
        return table;
      },
      get selected() {
        return selected;
      },
      filters,
      client: {
        from(t: string) {
          table = t;
          return chain;
        },
      } as never,
    };
  }

  it("reads the studio's ACTIVE OWNERS only, with their user ids", async () => {
    const admin = fakeAdmin({ data: [OWNER, OWNER2], error: null });
    expect(await loadActiveOwners(admin.client, "studio-1")).toEqual([OWNER, OWNER2]);
    expect(admin.table).toBe("practitioners");
    expect(admin.selected).toBe("id, user_id, display_name, email");
    expect(admin.filters).toEqual([
      ["studio_id", "studio-1"],
      ["role", "owner"],
      ["active", true],
    ]);
  });

  it.each([
    ["an error", { data: null, error: { code: "42501" } }],
    ["no rows array", { data: null, error: null }],
  ])("a failed read (%s) throws, so the caller can log it", async (_label, result) => {
    await expect(loadActiveOwners(fakeAdmin(result).client, "studio-1")).rejects.toThrow(/^owners_read_failed/);
  });
});
