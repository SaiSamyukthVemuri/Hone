import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));

const db = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>[]>, errors: new Set<string>(), clients: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    db.clients += 1;
    return {
      from(table: string) {
        const eqs: [string, unknown][] = [];
        let ins: [string, unknown[]] | null = null;
        const b: Record<string, unknown> = {};
        for (const m of ["select", "order", "limit"]) b[m] = () => b;
        b.eq = (col: string, val: unknown) => { eqs.push([col, val]); return b; };
        b.in = (col: string, vals: unknown[]) => { ins = [col, vals]; return b; };
        b.then = (res: (v: unknown) => unknown) => {
          const rows = (db.rows[table] ?? []).filter((r) => eqs.every(([c, v]) => r[c] === v) && (!ins || ins[1].includes(r[ins[0]])));
          return Promise.resolve(db.errors.has(table) ? { data: null, error: { code: "XX000" } } : { data: rows, error: null }).then(res);
        };
        return b;
      },
    };
  }),
}));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";
import { buildMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { applyDismissals, itemIdentity } from "@/lib/dashboard/needs-attention-visibility";
import { readFileSync } from "node:fs";

const { loadReversalAttention } = await import("@/lib/dashboard/reversal-attention");

const refund = (id: string, reversal_decision: string, over: Record<string, unknown> = {}) => ({
  id, appointment_id: "ap-1", studio_id: "st-1", kind: "payment_reversal", status: "succeeded", legacy: false, reversal_decision,
  amount_cents: 4000, currency: "cad", requested_at: "2026-12-10T15:00:00Z", ...over,
});
const owner = { studioId: "st-1", viewerIsOwner: true };
const needs = (reversals: Parameters<typeof buildNeedsAttention>[0]["reversals"]) => buildNeedsAttention({
  assistant: buildMissingRecordsAssistant({ unchartedAppointments: [], incompleteIntakes: [], sessions: [] }),
  intakesAwaitingReview: [], todo: { items: [], hasItems: false, moreCount: 0 }, reversals,
});

beforeEach(() => {
  db.errors.clear();
  db.clients = 0;
  db.rows = {
    payment_refunds: [refund("rv-open", "payer_unknown")],
    appointments: [{ id: "ap-1", studio_id: "st-1", client_id: "c-1", clients: { name: "Synthetic Client", preferred_name: null } }],
  };
});

describe("RULING 2 (Sam, 12 Dec 2026): an undecided payer shows under the owner's Needs attention", () => {
  it("the owner sees the item, linked to the visit, with the amount and no change to the client's balance", async () => {
    const read = await loadReversalAttention(owner);
    expect(read).toEqual({ ok: true, items: [{ refundId: "rv-open", appointmentId: "ap-1", clientId: "c-1", clientName: "Synthetic Client", at: "2026-12-10T15:00:00Z", amountCents: 4000, currency: "cad" }] });
    const model = needs(read.ok ? read.items : []);
    const [item] = model.clients[0].items;
    expect(item).toMatchObject({ kind: "reversal_payer", href: "/calendar/ap-1", actionLabel: "Reconcile", label: "Money returned: decide who owes it" });
    expect(item.detail).toBe("$40.00 CAD was returned and the payer is not recorded. The client's balance does not change until you decide.");
    const html = renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs: model, isOwner: true, dismissalsEnabled: true }));
    expect(html).toContain("Returned money");
    expect(html).toContain('data-attention-issue="reversal_payer"');
    expect(html).not.toContain('data-testid="attention-dismiss"');
  });
  it("a non-owner gets nothing: the loader refuses before any database read", async () => {
    expect(await loadReversalAttention({ studioId: "st-1", viewerIsOwner: false })).toEqual({ ok: false });
    expect(db.clients).toBe(0);
    const src = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
    expect(src).toMatch(/props\.isOwner\s*\?\s*loadReversalAttention\(\{ studioId: props\.studioId, viewerIsOwner: true \}\)/);
    expect(src.match(/loadReversalAttention\(/g)).toHaveLength(1);
  });
  it("the item clears once the owner decides: insurer, client owes, or client does not owe", async () => {
    for (const decided of ["paid_by_insurer", "client_owes", "client_does_not_owe"]) {
      db.rows.payment_refunds = [refund("rv-1", decided)];
      expect(await loadReversalAttention(owner)).toEqual({ ok: true, items: [] });
    }
  });
  it("only a succeeded, non-legacy reversal in this studio counts; a price reduction, a pending or failed refund, another studio's row do not", async () => {
    db.rows.payment_refunds = [
      refund("a", "payer_unknown", { status: "pending_stripe" }), refund("b", "payer_unknown", { status: "failed" }),
      refund("c", "payer_unknown", { kind: "price_reduction" }), refund("d", "payer_unknown", { studio_id: "st-2" }),
      refund("e", "payer_unknown", { legacy: true }),
    ];
    expect(await loadReversalAttention(owner)).toEqual({ ok: true, items: [] });
  });
  it("an unreadable read is reported as unavailable, never as an empty list", async () => {
    db.errors.add("payment_refunds");
    expect(await loadReversalAttention(owner)).toEqual({ ok: false });
    db.errors.clear(); db.errors.add("appointments");
    expect(await loadReversalAttention(owner)).toEqual({ ok: false });
  });
  it("the item cannot be dismissed: it has no dismissal identity and a stored dismissal does not hide it", () => {
    const model = needs([{ refundId: "rv-open", appointmentId: "ap-1", clientId: "c-1", clientName: "C", at: "2026-12-10T15:00:00Z", amountCents: 4000, currency: "cad" }]);
    const item = model.clients[0].items[0];
    expect(itemIdentity(item)).toBeNull();
    const { shown } = applyDismissals(model, [{ itemKey: item.id, instanceToken: "unstamped" }]);
    expect(shown.clients[0].items.map((i) => i.id)).toEqual([item.id]);
  });
});
