// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { field, leavePage, page, press, startAfter, takesNoTap } from "@/tests/helpers/slow-page";

const { sent, record } = vi.hoisted(() => {
  const sent: Array<Record<string, unknown>> = [];
  const record = async (given: unknown) => {
    sent.push(given instanceof FormData ? Object.fromEntries(given.entries()) : (given as Record<string, unknown>));
    return { ok: true as const };
  };
  return { sent, record };
});
vi.mock("next/navigation", () => {
  const router = { push: () => {}, refresh: () => {} };
  return { useRouter: () => router };
});
vi.mock("@/app/(app)/settings/payments/fee-settings-actions", () => ({ saveManualFeeRuleAction: record, setManualFeeEnabledAction: record }));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: record }));

const { TrackingProviderForm } = await import("@/app/(app)/settings/tracking/TrackingProviderForm");
const { FeeAmountsCard } = await import("@/app/(app)/settings/payments/FeeAmountsCard");
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

/** A person's tap. A box in a part that is not open yet takes none. */
const tap = (box: HTMLInputElement) => { if (!takesNoTap(box)) box.click(); };
/** The browser sets a box by itself, as after Back. It asks nobody and tells nobody. */
const putBack = (box: HTMLInputElement) => { box.checked = box.type === "radio" || !box.checked; };

describe.each([
  ["a tap before the page works", tap],
  ["a choice the browser puts back", putBack],
])("%s: what the page shows is what is saved", (_name, early) => {
  it("sending booking conversions", async () => {
    const box = () => field("input[type=checkbox]");
    await startAfter(createElement(TrackingProviderForm, {
      provider: "meta", providerLabel: "Meta", saveAction: record, clearTokenAction: record,
      current: { enabled: true, browserTagId: "123", testEventCode: null, tokenLast4: "1234", tokenStatus: "active" },
    }), () => early(box()));
    const shown = box().checked;
    await press("Save");
    expect(sent).toEqual([expect.objectContaining({ enabled: String(shown) })]);
    await act(async () => box().click());
    expect(box().checked).toBe(!shown);
    await press("Save");
    expect(sent[1]).toEqual(expect.objectContaining({ enabled: String(!shown) }));
  });

  it("the two fees and how they are counted", async () => {
    const fee = { enabled: true, mode: "percent" as const, percentBp: 5000, status: { saved: "On", effective: "Ready" } };
    const late = () => field("[data-testid=late-cancel-fee-enabled]");
    const fixed = () => field("[data-testid=late-cancel-fee-mode-fixed]");
    const says = () => field("[data-testid=late-cancel-fee-enabled-status]").textContent;
    await startAfter(createElement(FeeAmountsCard, { initialLateCancelCents: null, initialNoShowCents: null, lateCancel: fee, noShow: fee, currencyLabel: "CAD" }), () => {
      early(late());
      early(fixed());
    });
    expect({ shown: late().checked, says: says()?.includes("Saved as on") }).toEqual({ shown: true, says: true });
    expect(fixed().checked).toBe(false);
    expect(sent).toEqual([]);
    await act(async () => late().click());
    expect(sent).toEqual([{ feeType: "late_cancel", enabled: false, expectedEnabled: true }]);
    expect(late().checked).toBe(false);
    expect(says()).toContain("Off");
  });

  it("what a photo belongs to", async () => {
    const kind = (value: string) => field(`input[name=contextKind][value=${value}]`);
    await startAfter(createElement(PhotoUploadForm, { clientId: "client", sessionOptions: [{ id: "visit", startedAt: "2030-01-07T15:00:00.000Z", blocks: [{ id: "area", areaLabel: "Chin" }] }] } as never),
      () => early(kind("block")));
    const shown = [...page().querySelectorAll<HTMLInputElement>("input[name=contextKind]")].find((box) => box.checked)?.value;
    const says = field("[data-testid=upload-attach-summary]").textContent;
    expect([shown, says]).toEqual(["client", "Will attach as: Client photo."]);
    await act(async () => kind("block").click());
    expect(kind("block").checked).toBe(true);
    expect(field("[data-testid=upload-attach-summary]").textContent).toContain("choose a session and area");
  });
});
