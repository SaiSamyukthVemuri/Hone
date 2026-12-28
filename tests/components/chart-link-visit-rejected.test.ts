// @vitest-environment jsdom
import { Component, act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { redirect } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";

const link = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions", () => ({ linkChartToVisitAction: link }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("@/components/dashboard-checkout-entry", () => ({ DashboardCheckoutEntry: () => null }));
vi.mock("@/components/completed-visit-checkout", () => ({ CompletedVisitCheckout: () => null }));
const { ChartUnlinkedCheckout } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class Boundary extends Component<{ children?: ReactNode }, { error: { digest?: string } | null }> {
  state = { error: null as { digest?: string } | null };
  static getDerivedStateFromError(error: { digest?: string }) { return { error }; }
  render() { return this.state.error ? h("p", { "data-boundary": this.state.error.digest ?? "crash" }) : this.props.children; }
}

let root: Root;
let host: HTMLElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); link.mockReset(); });

async function pressLink() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(Boundary, null,
    h("textarea", { defaultValue: "" }),
    h(ChartUnlinkedCheckout, { sessionId: "s1", clientId: "c1", visits: [{ id: "v1", timeLabel: "2:00 PM" }] }))));
  host.querySelector("textarea")!.value = "Unsaved chart text";
  await act(async () => host.querySelector("form")!.requestSubmit());
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe("Link to visit when the request rejects", () => {
  it.each([
    ["a lost connection", new TypeError("Failed to fetch"), /may not have saved/],
    ["a sign-in page instead of an answer", new Error("An unexpected response was received from the server."), /Could not link this chart.*signed in/],
  ])("%s: the chart and its text stay, with the form's own error", async (_name, error, message) => {
    link.mockRejectedValueOnce(error);
    await pressLink();
    expect(link).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-boundary]")).toBeNull();
    expect(host.querySelector("textarea")!.value).toBe("Unsaved chart text");
    expect(host.querySelector('form [role="alert"]')!.textContent).toMatch(message);
    expect(host.querySelector<HTMLButtonElement>('form button[type="submit"]')!.disabled).toBe(false);
  });

  it("while linking, the button keeps its label's width, so the next button does not move under a second press", async () => {
    let answer!: (value: { ok: true }) => void;
    link.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await pressLink();
    const [label, busy] = [...host.querySelectorAll('form button[type="submit"] > span')];
    expect([label!.textContent, label!.className]).toEqual(["Link to today's 2:00 PM visit", "invisible"]);
    expect([busy!.textContent, busy!.className]).toEqual(["Linking…", "absolute"]);
    await act(async () => answer({ ok: true }));
  });

  it("lets a Next.js redirect through", async () => {
    link.mockImplementationOnce(async () => redirect("/login"));
    await pressLink();
    expect(host.querySelector<HTMLElement>("[data-boundary]")?.dataset.boundary).toMatch(/^NEXT_REDIRECT;.*\/login/);
  });
});
