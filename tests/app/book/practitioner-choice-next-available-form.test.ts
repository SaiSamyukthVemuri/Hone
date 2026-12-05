// @vitest-environment jsdom
// ===========================================================================
// HON-48 (Codex P2): the public form's "Next available" search carries the
// practitioner the visitor chose. The REAL PublicBookForm is mounted; only its
// Server Actions are replaced, so the assertion is on what the button sends.
// ===========================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nextCalls: Array<Record<string, unknown>> = [];
// When set, the next-available reply waits until the test releases it.
let holdNext = false;
const held: Array<(r: { ok: true; date: string | null }) => void> = [];
const slotCalls: Array<Record<string, unknown>> = [];
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchNextAvailableDateAction: async (p: Record<string, unknown>) => {
    nextCalls.push(p);
    if (holdNext) return new Promise((resolve) => held.push(resolve));
    return { ok: true, date: null };
  },
  fetchPublicSlotsAction: async (p: Record<string, unknown>) => {
    slotCalls.push(p);
    return { ok: true, slots: [] };
  },
  publicBookAppointmentAction: async () => ({ ok: false, error: "not used" }),
}));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({
  submitNewClientBookingWaitlistAction: async () => ({ ok: true as const }),
}));

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { PublicBookForm } = await import("@/app/book/[slug]/PublicBookForm");

const SERVICE = "svc-consult";
const CHOSEN = "44444444-4444-4444-8444-444444444444";
const OTHER = "77777777-7777-4777-8777-777777777777";
const SERVICES = [
  { id: SERVICE, studio_id: "studio-1", name: "New Client Consultation", modality: "consultation", default_duration_minutes: 45, price_cents: 0, active: true, sort_order: 0 },
] as unknown as Parameters<typeof PublicBookForm>[0]["services"];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  nextCalls.length = 0;
  slotCalls.length = 0;
  holdNext = false;
  held.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(PublicBookForm, {
        slug: "test-studio",
        studioName: "Test Studio",
        studioAddress: null,
        services: SERVICES,
        defaultDate: "2026-09-01",
        minDate: "2026-08-19",
        maxDate: "2026-10-19",
        practitionerChoices: { [SERVICE]: [{ id: CHOSEN, name: "Pat One" }, { id: OTHER, name: "Pat Two" }] },
      } as Parameters<typeof PublicBookForm>[0]),
    ),
  );
  const newClient = [...host.querySelectorAll("button")].find((b) => /new client/i.test(b.textContent ?? ""));
  expect(newClient).toBeDefined();
  await act(async () => newClient!.click());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function choose(value: string) {
  const picker = host.querySelector<HTMLSelectElement>('[data-testid="practitioner-picker"]');
  expect(picker).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    setter.call(picker, value);
    picker!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function findNext() {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Next available");
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

describe("Next available follows the practitioner choice", () => {
  it("sends the chosen practitioner", async () => {
    await choose(CHOSEN);
    await findNext();
    expect(nextCalls).toHaveLength(1);
    expect(nextCalls[0]).toMatchObject({ serviceId: SERVICE, practitionerId: CHOSEN });
  });

  it("sends no practitioner for No preference", async () => {
    await findNext();
    expect(nextCalls).toHaveLength(1);
    expect(nextCalls[0].practitionerId ?? null).toBeNull();
  });
});

describe("a late answer for an earlier practitioner is discarded (Codex P2)", () => {
  const dateValue = () => host.querySelector<HTMLInputElement>('input[type="date"]')!.value;

  it("A's 'nothing in the window' arriving after the switch to B leaves B's state untouched", async () => {
    await choose(CHOSEN);
    holdNext = true;
    await findNext();
    expect(nextCalls[0]).toMatchObject({ practitionerId: CHOSEN });
    await choose(OTHER);
    const before = dateValue();
    await act(async () => held[0]({ ok: true, date: null }));
    expect(host.textContent).not.toContain("No availability within the current booking window");
    expect(dateValue()).toBe(before);
  });

  it("A's found date arriving after the switch to B does not move B's date", async () => {
    await choose(CHOSEN);
    holdNext = true;
    await findNext();
    await choose(OTHER);
    const before = dateValue();
    await act(async () => held[0]({ ok: true, date: "2026-10-01" }));
    expect(dateValue()).toBe(before);
  });

  it("the current practitioner's own answer still applies", async () => {
    await choose(OTHER);
    holdNext = true;
    await findNext();
    await act(async () => held[0]({ ok: true, date: null }));
    expect(host.textContent).toContain("No availability within the current booking window");
  });
});
