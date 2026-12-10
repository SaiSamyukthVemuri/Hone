import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: async () => ({ ok: true }),
  waiveAppointmentFeeAction: async () => ({ ok: true }),
  supersedeAppointmentSettlementAction: async () => ({ ok: true }),
  undoSettlementForCardAction: async () => ({ ok: true }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { AppointmentSettlementControls } = await import("@/components/appointment-settlement-controls");
const { createElement } = await import("react");

// HON-215: "Undo, charge card instead" on a manually settled visit, owner only.
const APPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const METHODS = ["paid_cash", "paid_e_transfer", "paid_other_external", "waived", "still_owes"] as const;
function render(props: Record<string, unknown>): string {
  return renderToStaticMarkup(
    createElement(AppointmentSettlementControls, { appointmentId: APPT, isOwner: false, ...props } as never) as ReactNode,
  );
}

describe("who sees the undo", () => {
  it.each(METHODS)("the owner sees it on a live %s record", (m) => {
    const html = render({ settledMethod: m, settledId: SET, settledAmountCents: 4500, isOwner: true });
    expect(html).toContain('data-testid="settlement-undo-open"');
    expect(html).toContain("Undo, charge card instead");
  });

  it.each(METHODS)("a practitioner does not see it on a %s record", (m) => {
    const html = render({ settledMethod: m, settledId: SET, settledAmountCents: 4500, isOwner: false });
    expect(html).not.toContain("settlement-undo");
  });

  it("it is absent without the live record id (a failed read never targets a guess)", () => {
    const html = render({ settledMethod: "paid_e_transfer", settledId: null, settledAmountCents: 4500, isOwner: true });
    expect(html).not.toContain("settlement-undo");
  });

  it("an unsettled visit shows no undo", () => {
    expect(render({ settledMethod: null, isOwner: true })).not.toContain("settlement-undo");
  });
});

describe("wiring", () => {
  const src = readFileSync(path.join(__dirname, "../..", "components/appointment-settlement-controls.tsx"), "utf8");
  it("the form calls the undo action with the live record id and a required reason", () => {
    const body = src.slice(src.indexOf("function UndoForCard"));
    expect(body).toContain("undoSettlementForCardAction(fd)");
    expect(body).toContain('fd.set("settlement_id", settledId)');
    expect(body).toContain('fd.set("reason", reason.trim())');
    expect(body).toMatch(/if \(!reason\.trim\(\)\)/);
  });
});
