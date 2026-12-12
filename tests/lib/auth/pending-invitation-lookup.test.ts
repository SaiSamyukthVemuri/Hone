import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { findPendingInvitationId } from "@/lib/auth/pending-invitation-lookup";

type Row = { id: string; email: string; status: string; created_at: string };

function fakeClient(rows: Row[], fail = false): SupabaseClient {
  return {
    from: () => {
      let out = [...rows];
      const q = {
        select: () => q,
        eq: (col: keyof Row, v: string) => ((out = out.filter((r) => r[col] === v)), q),
        order: (col: keyof Row, opts?: { ascending?: boolean }) => {
          const dir = opts?.ascending === false ? -1 : 1;
          out = [...out].sort((a, b) => (a[col] < b[col] ? -dir : a[col] > b[col] ? dir : 0));
          return q;
        },
        limit: (n: number) => ((out = out.slice(0, n)), q),
        maybeSingle: async () => {
          if (fail) return { data: null, error: { message: "boom" } };
          if (out.length > 1) return { data: null, error: { message: "multiple rows returned" } };
          return { data: out[0] ?? null, error: null };
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const at = (d: string) => `2026-12-0${d}T10:00:00Z`;

describe("findPendingInvitationId", () => {
  it("an address invited by more than one studio may still sign up, and gets the earliest invitation", async () => {
    const client = fakeClient([
      { id: "b-later", email: "jane@example.test", status: "pending", created_at: at("5") },
      { id: "a-earlier", email: "jane@example.test", status: "pending", created_at: at("2") },
    ]);
    expect(await findPendingInvitationId(client, " Jane@Example.test ")).toEqual({ id: "a-earlier", failed: false });
  });

  it("two invitations created at the same instant resolve by id, whatever the row order", async () => {
    const same = at("3");
    const rows: Row[] = [
      { id: "id-2", email: "jane@example.test", status: "pending", created_at: same },
      { id: "id-1", email: "jane@example.test", status: "pending", created_at: same },
    ];
    expect(await findPendingInvitationId(fakeClient(rows), "jane@example.test")).toEqual({ id: "id-1", failed: false });
    expect(await findPendingInvitationId(fakeClient([...rows].reverse()), "jane@example.test")).toEqual({ id: "id-1", failed: false });
  });

  it("only pending invitations count", async () => {
    const client = fakeClient([
      { id: "acc", email: "jane@example.test", status: "accepted", created_at: at("1") },
      { id: "rev", email: "jane@example.test", status: "revoked", created_at: at("2") },
    ]);
    expect(await findPendingInvitationId(client, "jane@example.test")).toEqual({ id: null, failed: false });
  });

  it("a failed query reports failure", async () => {
    expect(await findPendingInvitationId(fakeClient([], true), "jane@example.test")).toEqual({ id: null, failed: true });
  });
});
