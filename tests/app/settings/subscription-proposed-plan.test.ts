// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Sam (6 Dec): "Change its plan" from the signup choice lands in the subscription change flow with the chosen plan
// selected. The dialog opens for review; nothing changes until the owner confirms there.
vi.mock("@/app/(app)/settings/subscription/actions", () => ({ changeSubscription: vi.fn() }));
import { SubscriptionControls } from "@/app/(app)/settings/subscription/subscription-controls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const opened = vi.fn();
beforeEach(() => {
  opened.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
    opened();
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
afterEach(() => document.body.replaceChildren());

async function mount(props: Partial<Parameters<typeof SubscriptionControls>[0]>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(SubscriptionControls, {
        kind: "tier",
        studioId: "s1",
        studioName: "Twin Solo Studio",
        current: "solo",
        version: "v1",
        soloImpact: null,
        periodEnd: "January 24, 2027",
        ...props,
      }),
    ),
  );
  return host;
}

it("opens the tier change with the proposed plan selected", async () => {
  const host = await mount({ proposed: "studio" });
  expect(opened).toHaveBeenCalledTimes(1);
  expect(host.querySelector<HTMLInputElement>('input[value="studio"]')!.checked).toBe(true);
  expect(host.textContent).toContain("Switch to Studio");
});

const confirm = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

const consent = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[name="charge_consent"]')!;

it("a dearer plan needs an empty box to be ticked, beside its price, tax, first day, monthly renewal and how to cancel", async () => {
  const host = await mount({ proposed: "studio" });
  const box = consent(host);
  expect([box.type, box.required, box.checked]).toEqual(["checkbox", true, false]);
  expect(box.closest("label")!.textContent).toBe(
    "I authorize Hone Care, Inc. to charge my card $99 USD every month for the Studio plan, plus any tax that applies, starting January 24, 2027, until I cancel.",
  );
  expect(document.getElementById(box.getAttribute("aria-describedby")!)!.textContent).toContain("There is no charge or credit today.");
  const form = host.querySelector("form")!;
  expect([form.checkValidity(), new FormData(form).get("charge_consent")]).toEqual([false, null]);
  await act(async () => box.click());
  expect([form.checkValidity(), new FormData(form).get("charge_consent")]).toEqual([true, "plan change 2026-12-26.studio.January 24, 2027"]);
  expect(host.textContent).toContain("There is no charge or credit today. Your subscription renews automatically every month");
  expect(host.textContent).toContain("You can cancel at any time in Settings, Subscription");
  expect(confirm(host).disabled).toBe(false);
});

it("a tick is gone when the window is opened again", async () => {
  const host = await mount({ proposed: "studio" });
  await act(async () => consent(host).click());
  const press = (text: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
  await press("Back");
  await press("Change tier");
  await act(async () => host.querySelector<HTMLInputElement>('input[value="studio"]')!.click());
  expect(consent(host).checked).toBe(false);
});

it("a cheaper plan keeps the whole sentence and the button, without a box", async () => {
  const host = await mount({ current: "studio", monthly: 9900, proposed: "solo", soloImpact: { version: "t1", owner: "Test owner", members: [], invitations: [], can_confirm: true } });
  expect(consent(host).type).toBe("hidden");
  expect(host.textContent).toContain(
    "By confirming, you authorize Hone Care, Inc. to charge your card $49 USD every month for the Solo plan, plus any tax that applies, starting January 24, 2027, until you cancel.",
  );
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  expect([host.querySelector("form")!.checkValidity(), confirm(host).disabled]).toEqual([true, false]);
});

it("cannot be confirmed without the first day of the new price, and says nothing about a charge for the current plan", async () => {
  const host = await mount({ proposed: "studio", periodEnd: null });
  expect(confirm(host).disabled).toBe(true);
  expect(host.textContent).toContain("We couldn’t load your renewal date.");
  expect(host.querySelector('input[name="charge_consent"]')).toBeNull();
  const same = await mount({});
  expect(confirm(same).disabled).toBe(true);
  expect(same.textContent).not.toMatch(/authorize Hone/);
});

it("does nothing for the current plan, for no proposal, or on the cancel control", async () => {
  await mount({ proposed: "solo" });
  await mount({});
  await mount({ kind: "cancel", proposed: "studio" });
  expect(opened).not.toHaveBeenCalled();
});

it.each([3900, 4899, undefined])("the Solo tier needs a fresh tick from a lower or unverified Studio rate of %s cents", async monthly => {
  const host = await mount({ current: "studio", monthly, proposed: "solo",
    soloImpact: { version: "t1", owner: "Test owner", members: [], invitations: [], can_confirm: true } });
  const form = host.querySelector("form")!;
  const box = consent(host);
  expect([box.type, box.required, box.checked]).toEqual(["checkbox", true, false]);
  expect([form.checkValidity(), new FormData(form).get("charge_consent")]).toEqual([false, null]);
  expect(host.textContent).toContain("By confirming, you authorize Hone Care, Inc. to charge your card $49 USD every month");
  expect(host.textContent).toContain("starting January 24, 2027, until you cancel.");
  await act(async () => box.click());
  expect(new FormData(form).get("charge_consent")).toBe("plan change 2026-12-26.solo.January 24, 2027.confirm." + (monthly ?? "unknown"));
  await act(async () => host.querySelector<HTMLInputElement>('input[value="studio"]')!.click());
  await act(async () => host.querySelector<HTMLInputElement>('input[value="solo"]')!.click());
  expect(consent(host).checked).toBe(false);
});

it.each([4900, 7950])("a confirmed earlier Studio rate of %i cents keeps confirmation by button for Solo", async monthly => {
  const host = await mount({ current: "studio", monthly, proposed: "solo",
    soloImpact: { version: "t1", owner: "Test owner", members: [], invitations: [], can_confirm: true } });
  expect(consent(host).type).toBe("hidden");
  expect(consent(host).value).toBe("plan change 2026-12-26.solo.January 24, 2027");
  expect(confirm(host).disabled).toBe(false);
});
