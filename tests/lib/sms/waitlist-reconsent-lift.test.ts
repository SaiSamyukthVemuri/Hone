import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression, type WaitlistLift } from "@/lib/sms/phone-suppression-lookup";
import { candidateRows, pagedSource, type FakeRow } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";

// HON-93 / 0428: the waitlist re-consent lift on the phone-wide STOP read (Privacy addendum D.3.5). The lift is decided in SQL
// (tests/db/waitlist-sms-reconsent-0428.db.test.ts); this proves the application only SUBTRACTS what SQL vouched for:
//   - it is read only when the number is suppressed, and only when the caller is a waitlist path that passed it;
//   - a lifted answer drops the ledger STOP and exactly the row stamps SQL named; any other matched stamp still suppresses;
//   - a failed lift read, or a lift that is not lifted, leaves the number suppressed (fail closed).

const OPTED_OUT = "2026-09-01T10:00:00.000Z";
const TARGET = "+1 (416) 555-7777";

function fakeAdmin(opts: { clients?: readonly FakeRow[]; prospects?: readonly FakeRow[]; ledgerStop?: boolean }) {
  const clientSource = pagedSource(() => opts.clients ?? []);
  const prospectSource = pagedSource(() => opts.prospects ?? []);
  const admin = {
    from: () => clientSource.query(),
    rpc(name: string, args?: Record<string, unknown>) {
      if (name === "sms_send_permission_facts" && opts.ledgerStop) {
        const base = permissionRpc(name, args)!;
        return Promise.resolve({
          ...base,
          data: { ...(base.data as object), keywords: [{ sender: "+15550001111", last_stop_at: OPTED_OUT, last_start_at: null, stop_stands: true }] },
        }) as never;
      }
      const permission = permissionRpc(name, args);
      if (permission) return Promise.resolve(permission) as never;
      return prospectSource.query();
    },
  };
  return admin as unknown as SupabaseClient;
}

const stamped = (id: string) => candidateRows(1, id, {}, { 1: { phone: TARGET, sms_opted_out_at: OPTED_OUT } });
const lifted = (ids: string[]): WaitlistLift => ({ ok: true, lifted: true, clearedRowIds: ids });

describe("the waitlist lift subtracts only what SQL vouched for", () => {
  it("a lifted ledger STOP no longer suppresses", async () => {
    const admin = fakeAdmin({ ledgerStop: true });
    expect(await lookupPhoneWideSuppression(admin, TARGET)).toEqual({ ok: true, suppressed: true });
    expect(await lookupPhoneWideSuppression(admin, TARGET, { lift: async () => lifted([]) })).toEqual({ ok: true, suppressed: false });
  });

  it("the row stamps SQL named are dropped; a matched stamp it did not name still suppresses", async () => {
    const prospects = stamped("p");
    const clients = stamped("c");
    const named = String(prospects[0]!.id);
    expect(
      await lookupPhoneWideSuppression(fakeAdmin({ prospects, ledgerStop: true }), TARGET, { lift: async () => lifted([named]) }),
    ).toEqual({ ok: true, suppressed: false });
    expect(
      await lookupPhoneWideSuppression(fakeAdmin({ prospects, clients, ledgerStop: true }), TARGET, { lift: async () => lifted([named]) }),
    ).toEqual({ ok: true, suppressed: true });
  });

  it("not lifted, or a failed lift read: still suppressed", async () => {
    const admin = fakeAdmin({ ledgerStop: true, prospects: stamped("p") });
    for (const answer of [{ ok: true, lifted: false, clearedRowIds: [] } as WaitlistLift, { ok: false } as WaitlistLift]) {
      expect(await lookupPhoneWideSuppression(admin, TARGET, { lift: async () => answer })).toEqual({ ok: true, suppressed: true });
    }
    expect(
      await lookupPhoneWideSuppression(admin, TARGET, {
        lift: async () => {
          throw new Error("boom");
        },
      }),
    ).toEqual({ ok: true, suppressed: true });
  });

  it("the lift is read only when the number is suppressed", async () => {
    const lift = vi.fn(async () => lifted([]));
    expect(await lookupPhoneWideSuppression(fakeAdmin({}), TARGET, { lift })).toEqual({ ok: true, suppressed: false });
    expect(lift).not.toHaveBeenCalled();
  });

  it("a failed phone-wide read is still ok:false, lift or not", async () => {
    const admin = {
      from: () => pagedSource(() => [], { fail: () => true }).query(),
      rpc: (name: string, args?: Record<string, unknown>) =>
        (permissionRpc(name, args) ? Promise.resolve(permissionRpc(name, args)) : pagedSource(() => []).query()) as never,
    } as unknown as SupabaseClient;
    expect(await lookupPhoneWideSuppression(admin, TARGET, { lift: async () => lifted([]) })).toEqual({ ok: false });
  });
});
