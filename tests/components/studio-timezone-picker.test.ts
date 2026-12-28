// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const browser = vi.hoisted(() => ({ zone: "America/Toronto" as string | null }));
vi.mock("@/lib/studios/browser-timezone", () => ({ browserTimezone: () => browser.zone }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { StudioTimezoneSelect } = await import("@/components/studio-timezone-select");
const { FormDirtyGuard } = await import("@/components/settings/form-dirty-guard");
const { UnsavedChangesProvider } = await import("@/components/settings/unsaved-changes");
const { timezoneOptions } = await import("@/lib/studios/timezone-labels");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ZONES = ["UTC", "America/Toronto", "America/New_York", "America/Los_Angeles", "Asia/Calcutta", "Europe/London", "Europe/Paris"];

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  browser.zone = "America/Toronto";
});

type MountProps = {
  current: string | null;
  suggestBrowserTimezone?: boolean;
  options?: ReturnType<typeof timezoneOptions>;
};

async function mount({ options = timezoneOptions(ZONES), ...props }: MountProps): Promise<HTMLFormElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  const form = document.createElement("form");
  host.appendChild(form);
  root = createRoot(form);
  await act(async () => {
    root!.render(createElement(StudioTimezoneSelect, { id: "tz", name: "timezone", options, ...props }));
  });
  return form;
}

async function mountGuarded(current: string): Promise<HTMLFormElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(
        UnsavedChangesProvider,
        null,
        createElement(
          "form",
          null,
          createElement(StudioTimezoneSelect, { id: "tz", name: "timezone", options: timezoneOptions(ZONES), current }),
          createElement(FormDirtyGuard, { name: "timezone-form", token: current }),
        ),
      ),
    );
  });
  return host.querySelector("form")!;
}

function isDirty(): boolean {
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);
  return beforeUnload.defaultPrevented;
}

const liveRegion = () => document.querySelector('[data-timezone-search-status]') as HTMLElement | null;

const select = () => document.querySelector("select") as HTMLSelectElement;
const search = () => document.querySelector('input[type="search"]') as HTMLInputElement | null;
const shown = () => [...select().options].filter((o) => o.value !== "").map((o) => o.value);
const suggestion = () => [...document.querySelectorAll("button")].find((b) => /browser/i.test(b.textContent ?? ""));

async function type(text: string) {
  const input = search()!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    setter.call(select(), value);
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("admin studio creation (no saved zone, no suggestion)", () => {
  it("selects nothing by default and requires a choice", async () => {
    const form = await mount({ current: null });
    expect(select().value).toBe("");
    expect(select().required).toBe(true);
    expect(form.checkValidity()).toBe(false);
    expect(new FormData(form).get("timezone") ?? "").toBe("");
  });

  it("offers no browser suggestion, even when the browser's zone is listed", async () => {
    await mount({ current: null });
    expect(suggestion()).toBeUndefined();
    expect(select().value).toBe("");
  });

  it("lists every supported zone it was given", async () => {
    await mount({ current: null });
    expect(shown()).toEqual(ZONES);
  });
});

describe("the picker everywhere", () => {
  it("shows friendly names and submits the IANA identifier", async () => {
    const form = await mount({ current: null });
    const toronto = [...select().options].find((o) => o.value === "America/Toronto")!;
    expect(toronto.textContent).toMatch(/, Toronto \(America\/Toronto\)$/);
    await choose("America/Toronto");
    expect(new FormData(form).get("timezone")).toBe("America/Toronto");
    expect(form.checkValidity()).toBe(true);
  });

  it("searches by city", async () => {
    await mount({ current: null });
    await type("kolkata");
    expect(shown()).toEqual(["Asia/Calcutta"]);
  });

  it("searches by abbreviation and by region", async () => {
    await mount({ current: null });
    await type("PST");
    expect(shown()).toEqual(["America/Los_Angeles"]);
    await type("europe");
    expect(shown()).toEqual(["Europe/London", "Europe/Paris"]);
  });

  it("says so when nothing matches, in a live region that was already there", async () => {
    await mount({ current: null });
    const region = liveRegion();
    expect(region).not.toBeNull();
    expect(region!.getAttribute("role")).toBe("status");
    expect(region!.getAttribute("aria-live")).toBe("polite");
    expect(region!.hidden).toBe(false);
    expect(region!.className.split(/\s+/).some((c) => /(^|:)hidden$|^sr-only$|^invisible$/.test(c))).toBe(false);
    expect(region!.textContent).toBe("");
    await type("atlantis");
    expect(shown()).toEqual([]);
    expect(liveRegion()).toBe(region);
    expect(region!.textContent).toMatch(/No timezone matches/);
    await type("toronto");
    expect(liveRegion()).toBe(region);
    expect(region!.textContent).toBe("");
  });

  it("shows the labels it was given and never works them out in the browser", async () => {
    const options = [
      { value: "America/Toronto", label: "Curated name, Toronto", words: ["curated", "toronto"], abbreviations: [] },
      { value: "Europe/Paris", label: "Another name, Paris", words: ["another", "paris"], abbreviations: [] },
    ];
    await mount({ current: "Europe/Paris", options });
    expect([...select().options].map((o) => o.textContent)).toEqual([
      "Curated name, Toronto (America/Toronto)",
      "Another name, Paris (Europe/Paris)",
    ]);
    expect(select().selectedOptions[0]?.textContent).toBe("Another name, Paris (Europe/Paris)");
    expect(document.body.textContent?.match(/Another name, Paris/g)).toHaveLength(1);
    expect([...select().options].every(option => option.childNodes.length === 1)).toBe(true);
    await type("curated");
    expect(shown()).toEqual(["Europe/Paris", "America/Toronto"]);
  });

  it("the search box is never submitted and Enter in it does not submit the form", async () => {
    const form = await mount({ current: null });
    const submitted = vi.fn((e: Event) => e.preventDefault());
    form.addEventListener("submit", submitted);
    await type("toronto");
    expect(search()!.name).toBe("");
    expect([...new FormData(form).keys()]).toEqual(["timezone"]);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    search()!.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
  });
});

describe("studio settings (saved zone)", () => {
  it("keeps the saved zone selected, even while a search hides it", async () => {
    const form = await mount({ current: "Europe/London" });
    expect(select().value).toBe("Europe/London");
    await type("toronto");
    expect(shown()).toContain("Europe/London");
    expect(new FormData(form).get("timezone")).toBe("Europe/London");
  });

  it("still shows the existing-appointments warning when the zone changes", async () => {
    await mount({ current: "Europe/London" });
    expect(document.body.textContent).not.toMatch(/Existing appointments keep their exact moment/);
    await choose("America/Toronto");
    expect(document.body.textContent).toMatch(/Existing appointments keep their exact moment/);
  });

  it("a user's choice reaches the form as a change, so the unsaved-changes guard sees it", async () => {
    const form = await mount({ current: "Europe/London" });
    const seen: string[] = [];
    form.addEventListener("change", () => seen.push(String(new FormData(form).get("timezone"))));
    await choose("America/Toronto");
    expect(seen.at(-1)).toBe("America/Toronto");
  });
});

describe("with the real unsaved-changes guard", () => {
  it("typing a search leaves the form clean, and choosing a zone makes it dirty", async () => {
    await mountGuarded("Europe/London");
    expect(isDirty()).toBe(false);
    await type("toronto");
    expect(isDirty()).toBe(false);
    await choose("America/Toronto");
    expect(isDirty()).toBe(true);
  });
});

describe("the browser suggestion is opt-in", () => {
  it("is offered only when a caller turns it on", async () => {
    await mount({ current: "Europe/London", suggestBrowserTimezone: true });
    expect(suggestion()?.textContent).toContain("Toronto");
  });

  it("neither admin creation nor studio settings turns it on", () => {
    const settings = readFileSync("app/(app)/settings/booking/BookingView.tsx", "utf8");
    expect(settings).toContain("StudioTimezoneSelect");
    expect(settings).toMatch(/options=\{timezoneOptions\(/);
    expect(settings).not.toMatch(/suggestBrowserTimezone(?!=\{false\})/);
    expect(readFileSync("app/admin/studios/offer-wizard.tsx", "utf8")).not.toMatch(/suggestBrowserTimezone|resolvedOptions/);
  });
});
