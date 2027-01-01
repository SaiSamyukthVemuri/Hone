// @vitest-environment jsdom
import { act, createElement, startTransition, Suspense, use, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { buildOnboardingModel, type OnboardingModel } from "@/lib/onboarding/steps";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => {
  const ok = async () => ({ ok: true });
  return {
    acknowledgeWelcomeAction: ok, completeOnboardingAction: ok, confirmStudioTimezoneAction: ok, dismissOnboardingAction: ok, markCelebrationShownAction: ok,
    reopenOnboardingAction: ok, saveStudioDetailsAction: ok, setOnboardingStepAction: ok, skipPaymentsAction: ok,
  };
});
const { OnboardingSurface } = await import("@/app/(app)/dashboard/onboarding/OnboardingSurface");

const model = (hasService: boolean, completedAt: string | null) => buildOnboardingModel(
  {
    studioName: "Studio X", hasSlug: true, hasService, hasAvailability: true, isPubliclyBookable: true, bookingReadiness: { state: "ready" },
    publicBookingUrl: "https://example.test/book/x", paymentsReady: true, studioTimezone: "America/Toronto", timezoneChoices: ["America/Toronto"],
  },
  { currentStep: "done", completedSteps: ["welcome", "timezone"], skippedSteps: [], dismissedAt: null, completedAt, celebratedAt: "2026-07-21T00:00:00Z" },
);
const DONE_AT = "2026-07-21T00:00:00Z";
type Page = { model: OnboardingModel; rest: Promise<string> | null };

function Rest({ rest }: { rest: Promise<string> | null }) {
  return createElement("p", null, rest ? use(rest) : "first page");
}

let host: HTMLElement;
let unmount: () => void;
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { act(() => unmount()); host.remove(); });

async function mountAndFinishSetup() {
  let show!: (page: Page) => void;
  function Dashboard() {
    const [page, setPage] = useState<Page>({ model: model(true, null), rest: null });
    show = setPage;
    return createElement(Suspense, null, createElement(OnboardingSurface, { model: page.model, initialOpen: true }), createElement(Rest, { rest: page.rest }));
  }
  host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  unmount = () => root.unmount();
  await act(async () => root.render(createElement(Dashboard)));
  const finish = [...document.querySelectorAll("button")].find((b) => b.textContent === "Go to dashboard")!;
  await act(async () => finish.click());
  return (page: Page) => act(async () => startTransition(() => show(page)));
}
const card = () => host.textContent!.includes("Finish setting up your studio");

// The rest of a page often arrives after the setup card's own data, so React starts that render, waits, and starts it again.
it.each([
  { confirmed: true, waits: false },
  { confirmed: true, waits: true },
  { confirmed: false, waits: false },
  { confirmed: false, waits: true },
])("setup that is incomplete again shows its card (completion confirmed first: $confirmed, page arrives in parts: $waits)", async ({ confirmed, waits }) => {
  const navigate = await mountAndFinishSetup();
  expect(card()).toBe(false);
  if (confirmed) {
    await navigate({ model: model(true, DONE_AT), rest: null });
    expect(card()).toBe(false);
  }
  let arrive!: (text: string) => void;
  const rest = waits ? new Promise<string>((resolve) => { arrive = resolve; }) : null;
  await navigate({ model: model(false, DONE_AT), rest });
  if (waits) {
    expect(host.textContent).toContain("first page");
    await act(async () => { arrive("next page"); await rest; });
    expect(host.textContent).toContain("next page");
  }
  expect(card()).toBe(true);
});
